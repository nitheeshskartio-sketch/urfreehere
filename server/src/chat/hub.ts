import { randomBytes } from 'node:crypto';
import type { Express } from 'express';
import type { Namespace, Server, Socket } from 'socket.io';
import { buildIceConfig } from '../ice.js';
import { TokenBucket, WindowLimiter } from '../rateLimit.js';
import {
  AUTH_PREFIX,
  isUserId,
  keyFromJwk,
  newNonce,
  parsePublicJwk,
  userIdFromJwk,
  verifySignature,
  type PublicJwk,
} from './identity.js';
import { AccountStore, parseProfile, toPublic, type AccountLinks } from './accounts.js';
import { InviteStore, type InvitePreview, type JoinRequest } from './invites.js';
import { bannedIds, settings } from '../settings.js';
import { PushService } from './push.js';
import { fetchPreview, type LinkPreview } from './preview.js';
import { Mailbox } from './mailbox.js';
import { initNews, reactNews } from '../news.js';

/**
 * Humble signaling hub (Socket.IO namespace "/chat").
 *
 * Responsibilities, and nothing more:
 *  - authenticate a socket as the owner of a chat ID (signed challenge)
 *  - presence for IDs a client explicitly watches
 *  - relay WebRTC offers/answers/ICE between authenticated users
 *  - group invitations: metadata, preview, join requests routed to online members
 *
 * Chat messages and files don't pass through this server, except through the
 * relay below when two people can't connect directly; relayed frames are
 * forwarded and never stored.
 */

export interface ChatHubOptions {
  clientIp: (socket: Socket) => string;
  dataFile: string | null;
  production: boolean;
  /** MongoDB accounts; null when MONGODB_URI isn't configured. */
  accounts: Promise<AccountStore> | null;
  /** Per-user relay budget; 0 disables the relay. */
  relayMbPerHour: number;
  push: { publicKey: string; privateKey: string; subject: string };
}

interface Session {
  userId: string;
  /** Random ID of the browser profile; tabs of one browser share it. */
  deviceId: string;
  publicKey: PublicJwk;
  socket: Socket;
  watching: Set<string>;
  groups: Set<string>;
}

const MAX_WATCH = 1000;
const MAX_GROUPS = 300;
const MAX_SIGNAL_BYTES = 40 * 1024;
const SIGNAL_KINDS = new Set(['offer', 'answer', 'ice', 'connect', 'bye']);
const GROUP_ID_RE = /^[A-Za-z0-9_-]{16,40}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{22,64}$/;
const DEVICE_RE = /^[A-Za-z0-9_-]{16,64}$/;
/** One relayed frame: control messages are split at 32 KB, file chunks are 16 KB. */
const MAX_RELAY_BYTES = 48 * 1024;

function relaySize(v: unknown): number {
  if (v instanceof ArrayBuffer) return v.byteLength;
  if (ArrayBuffer.isView(v)) return v.byteLength;
  if (v && typeof v === 'object') {
    let n = 0;
    for (const x of Object.values(v as Record<string, unknown>)) n += relaySize(x) + 16;
    return n;
  }
  return typeof v === 'string' ? v.length : 8;
}

type Ack = (response: Record<string, unknown>) => void;
const ackOf = (fn: unknown): Ack => (typeof fn === 'function' ? (fn as Ack) : () => {});

function jsonSize(v: unknown): number {
  try {
    return JSON.stringify(v).length;
  } catch {
    return Infinity;
  }
}

function str(v: unknown, max: number): string | null {
  return typeof v === 'string' && v.length <= max ? v : null;
}

const GROUP_ID = /^[A-Za-z0-9_-]{16,40}$/;

/** Contact and group IDs a client asks the server to keep for its next device. */
function parseLinks(v: unknown): AccountLinks | null {
  const p = v as { contacts?: unknown; groups?: unknown } | null;
  if (!p || !Array.isArray(p.contacts) || !Array.isArray(p.groups) || p.contacts.length > 1000 || p.groups.length > 300) return null;
  const contacts: AccountLinks['contacts'] = [];
  for (const c of p.contacts as { id?: unknown; blocked?: unknown }[]) {
    if (!c || !isUserId(c.id)) return null;
    contacts.push({ id: c.id, blocked: c.blocked === true });
  }
  const groups: AccountLinks['groups'] = [];
  for (const g of p.groups as { id?: unknown; members?: unknown }[]) {
    if (!g || typeof g.id !== 'string' || !GROUP_ID.test(g.id) || !Array.isArray(g.members) || g.members.length > 64) return null;
    groups.push({ id: g.id, members: g.members.filter(isUserId) });
  }
  return { contacts, groups };
}

function parsePreview(v: unknown): InvitePreview | null {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  const name = str(p.name, 80);
  const description = str(p.description ?? '', 500);
  const image = p.image == null ? null : str(p.image, 48 * 1024);
  if (!name || description === null || (p.image != null && (!image || !image.startsWith('data:image/')))) return null;
  const memberCount = Number.isInteger(p.memberCount) ? Math.max(0, Math.min(1000, p.memberCount as number)) : 0;
  return { name, description, image, memberCount };
}

export function attachChat(io: Server, app: Express, opts: ChatHubOptions) {
  const nsp: Namespace = io.of('/chat');
  let accounts: AccountStore | null = null;
  let accountsError = false;
  opts.accounts
    ?.then((a) => {
      accounts = a;
      console.log('[chat] MongoDB accounts connected');
    })
    .catch((err: Error) => {
      accountsError = true;
      console.error('[chat] MongoDB unavailable, accounts disabled:', err.message);
    });
  const accountsConfigured = () => !!opts.accounts && !accountsError;
  const invites = new InviteStore(opts.dataFile);
  const sessions = new Map<string, Session>(); // userId -> session
  const watchers = new Map<string, Set<string>>(); // watched userId -> watcher userIds
  const groupMembers = new Map<string, Set<string>>(); // groupId -> online userIds that announced it

  // Relay budget per user per hour (bytes), so one person can't run up the server's bandwidth.
  const relayBudget = new Map<string, { bytes: number; resetAt: number }>();
  let relayedBytes = 0;
  let relayedSince = Date.now();
  const relayAllowed = (userId: string, bytes: number) => {
    const now = Date.now();
    let b = relayBudget.get(userId);
    if (!b || b.resetAt <= now) relayBudget.set(userId, (b = { bytes: 0, resetAt: now + 60 * 60 * 1000 }));
    if (b.bytes + bytes > opts.relayMbPerHour * 1024 * 1024) return false;
    b.bytes += bytes;
    if (now - relayedSince > 60 * 60 * 1000) {
      relayedSince = now;
      relayedBytes = 0;
    }
    relayedBytes += bytes;
    return true;
  };

  const windowMs = 10 * 60 * 1000;
  const scale = opts.production ? 1 : 20;
  const connectLimiter = new WindowLimiter(120 * scale, windowMs);
  const lookupLimiter = new WindowLimiter(120 * scale, windowMs);
  // Link previews: per person, and a short cache so the same link isn't fetched again and again.
  const previewLimiter = new WindowLimiter(60 * scale, windowMs); // previews also load for links in older messages
  const previewCache = new Map<string, { at: number; preview: LinkPreview | null }>();
  const joinLimiter = new WindowLimiter(20 * scale, windowMs);
  const inviteLimiter = new WindowLimiter(30 * scale, windowMs);

  // --- REST: public invite preview (no auth needed to see what you're joining)
  app.get('/api/chat/invites/:key', (req, res) => {
    const ip = req.ip ?? 'unknown';
    if (!lookupLimiter.take(ip)) return res.status(429).json({ error: 'RATE_LIMITED' });
    const key = String(req.params.key ?? '');
    if (key.length > 64) return res.status(400).json({ error: 'INVALID' });
    const inv = invites.find(key);
    if (!inv) return res.status(404).json({ error: 'NOT_FOUND' });
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      token: inv.token,
      groupId: inv.groupId,
      preview: inv.preview,
      status: invites.status(inv),
      expiresAt: inv.expiresAt,
      // Signed by a group admin; the joiner embeds it in a signed join request.
      signedInvite: inv.signedInvite,
    });
  });

  const emitTo = (userId: string, event: string, payload: unknown) => {
    sessions.get(userId)?.socket.emit(event, payload);
  };

  const notifyPresence = (userId: string, online: boolean) => {
    for (const w of watchers.get(userId) ?? []) emitTo(w, 'presence', { userId, online });
  };

  const push = new PushService({ accounts: opts.accounts, production: opts.production, ...opts.push });
  const mailbox = new Mailbox(opts.accounts, opts.production);
  initNews(opts.accounts);

  const deliverPending = (groupId: string, toUserId?: string) => {
    for (const req of invites.pendingFor(groupId)) {
      if (toUserId) emitTo(toUserId, 'group:join-request', req);
      else for (const m of groupMembers.get(groupId) ?? []) emitTo(m, 'group:join-request', req);
    }
  };

  nsp.use((socket, next) => {
    if (!connectLimiter.take(opts.clientIp(socket))) return next(new Error('RATE_LIMITED'));
    next();
  });

  nsp.on('connection', (socket) => {
    const ip = opts.clientIp(socket);
    const bucket = new TokenBucket(60, 240);
    // Relayed frames come in bursts (sync batches, file chunks); bytes are capped separately.
    const relayBucket = new TokenBucket(400, 1200);
    let session: Session | null = null;
    let pendingAuth: { userId: string; jwk: PublicJwk; nonce: string } | null = null;

    // Step 1: client says who it is; we answer with a challenge.
    socket.on('auth:hello', (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const p = payload as { userId?: unknown; publicKey?: unknown } | null;
      const jwk = parsePublicJwk(p?.publicKey);
      if (!jwk || !isUserId(p?.userId) || userIdFromJwk(jwk) !== p!.userId) return ack({ ok: false, error: 'BAD_IDENTITY' });
      pendingAuth = { userId: p!.userId as string, jwk, nonce: newNonce() };
      ack({ ok: true, nonce: pendingAuth.nonce });
    });

    // Step 2: client proves it holds the private key.
    /**
     * Step 2: client proves it holds the private key, and says what it wants:
     *  - create: new account (or reactivate a removed one) with the given profile
     *  - login:  sign in on this device with a login code; the account must exist
     *  - resume: normal reconnect; the account must still exist
     */
    socket.on('auth:prove', async (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      if (!pendingAuth) return ack({ ok: false, error: 'NO_CHALLENGE' });
      const p = (payload ?? {}) as { signature?: unknown; mode?: unknown; profile?: unknown; deviceId?: unknown };
      const key = keyFromJwk(pendingAuth.jwk);
      const sig = str(p.signature, 200);
      if (!key || !sig || !verifySignature(key, AUTH_PREFIX + pendingAuth.nonce, sig)) {
        pendingAuth = null;
        return ack({ ok: false, error: 'BAD_SIGNATURE' });
      }
      const { userId, jwk } = pendingAuth;
      pendingAuth = null;
      const mode = p.mode === 'create' || p.mode === 'login' ? p.mode : 'resume';
      if (bannedIds.has(userId)) return ack({ ok: false, error: 'BANNED' });
      // Older clients send no device ID: treat each of their sockets as its own device-less session.
      const deviceId = typeof p.deviceId === 'string' && DEVICE_RE.test(p.deviceId) ? p.deviceId : '';

      let account = null;
      let links: AccountLinks | null = null;
      let discoverable = true;
      if (accountsConfigured()) {
        if (!accounts) return ack({ ok: false, error: 'ACCOUNTS_STARTING' });
        try {
          if (mode === 'create') {
            const profile = parseProfile(p.profile);
            if (!profile) return ack({ ok: false, error: 'INVALID_PROFILE' });
            if (!settings.signupsOpen && !(await accounts.get(userId))) return ack({ ok: false, error: 'SIGNUPS_CLOSED' });
            const created = await accounts.upsert(userId, jwk, profile);
            discoverable = created.discoverable !== false;
            account = toPublic(created);
            if (deviceId) await accounts.setDevice(userId, deviceId);
          } else {
            const doc = await accounts.get(userId);
            if (!doc) return ack({ ok: false, error: 'ACCOUNT_NOT_FOUND' });
            if (mode === 'login') {
              // Signing in with the login code makes this the account's only device.
              if (deviceId) await accounts.setDevice(userId, deviceId);
              await push.forgetUser(userId); // the old device must not keep getting notifications
              links = doc.links ?? null;
            } else if (deviceId && doc.deviceId && doc.deviceId !== deviceId) {
              // Someone signed in with the login code on another device since: this one lost access.
              return ack({ ok: false, error: 'DEVICE_REPLACED' });
            } else if (deviceId && !doc.deviceId) {
              await accounts.setDevice(userId, deviceId); // accounts from before device tracking
            }
            await accounts.touch([userId]);
            discoverable = doc.discoverable !== false;
            account = { ...toPublic(doc), ...(doc.pinResetAt ? { pinResetAt: doc.pinResetAt.getTime() } : {}) };
          }
        } catch (err) {
          console.error('[chat] account lookup failed:', (err as Error).message);
          return ack({ ok: false, error: 'ACCOUNTS_UNAVAILABLE' });
        }
      }
      if (socket.disconnected) return;

      // One live session per identity: a newer tab or device takes over.
      const previous = sessions.get(userId);
      if (previous && previous.socket.id !== socket.id) {
        // Another tab of the same browser just takes over; a login-code sign-in on another device signs this one out.
        const otherDevice = mode === 'login' && (!deviceId || previous.deviceId !== deviceId);
        previous.socket.emit('session:replaced', { reason: otherDevice ? 'new-device' : 'tab' });
        previous.socket.disconnect(true);
      }
      session = { userId, deviceId, publicKey: jwk, socket, watching: new Set(), groups: new Set() };
      sessions.set(userId, session);
      notifyPresence(userId, true);
      ack({ ok: true, ice: buildIceConfig(), account, accounts: accountsConfigured(), discoverable, ...(links ? { links } : {}) });
    });

    socket.on('profile:update', async (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s || !bucket.take()) return;
      const profile = parseProfile((payload as { profile?: unknown } | null)?.profile);
      if (!profile) return ack({ ok: false, error: 'INVALID_PROFILE' });
      if (!accounts) return ack({ ok: true, stored: false });
      try {
        await accounts.updateProfile(s.userId, profile);
        ack({ ok: true, stored: true });
      } catch {
        ack({ ok: false, error: 'ACCOUNTS_UNAVAILABLE' });
      }
    });

    /** The chat list (contact and group IDs, no messages) kept for this account's next device. */
    socket.on('account:links', async (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s || !bucket.take()) return;
      if (jsonSize(payload) > 256 * 1024) return ack({ ok: false, error: 'TOO_LARGE' });
      const links = parseLinks(payload);
      if (!links) return ack({ ok: false, error: 'INVALID' });
      if (!accounts) return ack({ ok: true, stored: false });
      try {
        await accounts.setLinks(s.userId, links);
        ack({ ok: true, stored: true });
      } catch {
        ack({ ok: false, error: 'ACCOUNTS_UNAVAILABLE' });
      }
    });

    // --- Web Push: notifications while the app is closed (no message content).
    socket.on('push:key', async (_p: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      if (!authed(ack)) return;
      const key = await push.publicKey();
      ack(key ? { ok: true, key } : { ok: false, error: 'UNAVAILABLE' });
    });

    socket.on('push:subscribe', async (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s || !bucket.take()) return;
      if (jsonSize(payload) > 4096) return ack({ ok: false, error: 'TOO_LARGE' });
      ack((await push.subscribe(s.userId, (payload as { sub?: unknown } | null)?.sub)) ? { ok: true } : { ok: false, error: 'INVALID' });
    });

    socket.on('push:unsubscribe', async (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s) return;
      await push.unsubscribe(s.userId, (payload as { endpoint?: unknown } | null)?.endpoint);
      ack({ ok: true });
    });

    /** A message for someone whose app is closed: push "X sent you a message". */
    // --- Official Humble chat: react to a post ------------------------------------
    socket.on('news:react', async (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s || !bucket.take()) return;
      const p = (payload ?? {}) as { id?: unknown; emoji?: unknown };
      if (typeof p.id !== 'string' || (p.emoji !== null && typeof p.emoji !== 'string')) return ack({ ok: false, error: 'INVALID' });
      if (!(await reactNews(p.id, s.userId, p.emoji as string | null))) return ack({ ok: false, error: 'INVALID' });
      nsp.emit('news:changed');
      ack({ ok: true });
    });

    // --- Mailbox: locked messages for people who are offline -----------------
    socket.on('mail:put', async (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s) return;
      const p = (payload ?? {}) as { to?: unknown; env?: unknown };
      if (!isUserId(p.to) || p.to === s.userId || typeof p.env !== 'string' || !p.env.startsWith('v1.')) return ack({ ok: false, error: 'INVALID' });
      if (bannedIds.has(s.userId)) return ack({ ok: false, error: 'BANNED' });
      try {
        const r = await mailbox.put(s.userId, p.to, p.env);
        if ('error' in r) return ack({ ok: false, error: r.error });
        // Online: tell their app to collect it now.
        sessions.get(p.to)?.socket.emit('mail:new');
        ack({ ok: true, id: r.id });
      } catch {
        ack({ ok: false, error: 'UNAVAILABLE' });
      }
    });

    socket.on('mail:fetch', async (_p: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s) return;
      try {
        ack({ ok: true, mail: await mailbox.fetch(s.userId) });
      } catch {
        ack({ ok: false, error: 'UNAVAILABLE' });
      }
    });

    socket.on('mail:ack', async (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s) return;
      const ids = (payload as { ids?: unknown } | null)?.ids;
      if (!Array.isArray(ids)) return ack({ ok: false, error: 'INVALID' });
      await mailbox.ack(s.userId, ids as string[]).catch(() => {});
      ack({ ok: true });
    });

    /** Link preview for a URL the sender typed (only when they turned previews on). */
    socket.on('link:preview', async (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s) return;
      const url = (payload as { url?: unknown } | null)?.url;
      if (typeof url !== 'string' || url.length > 2000 || !/^https?:\/\//i.test(url)) return ack({ ok: false, error: 'INVALID' });
      const hit = previewCache.get(url);
      if (hit && Date.now() - hit.at < 30 * 60_000) return ack({ ok: true, preview: hit.preview });
      if (!previewLimiter.take(`u:${s.userId}`)) return ack({ ok: false, error: 'RATE_LIMITED' });
      let preview: LinkPreview | null = null;
      try {
        preview = await fetchPreview(url);
      } catch {
        preview = null;
      }
      previewCache.set(url, { at: Date.now(), preview });
      if (previewCache.size > 500) previewCache.delete(previewCache.keys().next().value as string);
      ack({ ok: true, preview });
    });

    socket.on('push:notify', async (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s) return;
      const p = (payload ?? {}) as { to?: unknown; conv?: unknown; group?: unknown; mention?: unknown };
      const to = p.to;
      const conv = typeof p.conv === 'string' ? p.conv : '';
      if (!isUserId(to) || to === s.userId) return ack({ ok: false, error: 'INVALID' });
      // Only for a chat the sender is really part of: their direct chat, or a group they announced.
      const dm = conv === (s.userId < to ? `dm:${s.userId}:${to}` : `dm:${to}:${s.userId}`);
      const group = conv.startsWith('g:') && s.groups.has(conv.slice(2));
      if (!dm && !group) return ack({ ok: false, error: 'INVALID' });
      // Online: their app is running and shows its own notification.
      if (sessions.has(to)) return ack({ ok: true, sent: 0, online: true });
      const groupName = group ? str(p.group, 80)?.trim() || 'a group' : null;
      ack({ ok: true, sent: await push.notify(s.userId, to, conv, groupName, group && p.mention === true) });
    });

    /** "People on Humble": discoverable members to start a chat with (never suspended ones). */
    socket.on('directory:suggest', async (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s) return;
      if (!lookupLimiter.take(`u:${s.userId}`)) return ack({ ok: false, error: 'RATE_LIMITED' });
      const p = (payload ?? {}) as { q?: unknown; exclude?: unknown };
      const exclude = Array.isArray(p.exclude) ? p.exclude.filter(isUserId).slice(0, 1000) : [];
      if (!accounts) return ack({ ok: true, enabled: false, profiles: [] });
      try {
        const docs = await accounts.suggest([s.userId, ...exclude, ...bannedIds], typeof p.q === 'string' ? p.q : '');
        ack({ ok: true, enabled: true, profiles: docs.map(toPublic) });
      } catch {
        ack({ ok: false, error: 'ACCOUNTS_UNAVAILABLE' });
      }
    });

    socket.on('profile:discoverable', async (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s || !bucket.take()) return;
      const on = (payload as { on?: unknown } | null)?.on;
      if (typeof on !== 'boolean') return ack({ ok: false, error: 'INVALID' });
      if (!accounts) return ack({ ok: false, error: 'ACCOUNTS_UNAVAILABLE' });
      try {
        await accounts.setDiscoverable(s.userId, on);
        ack({ ok: true, discoverable: on });
      } catch {
        ack({ ok: false, error: 'ACCOUNTS_UNAVAILABLE' });
      }
    });

    /** Public profile (name, status, picture, public key) for chat IDs. */
    socket.on('profile:lookup', async (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s) return;
      if (!lookupLimiter.take(`u:${s.userId}`)) return ack({ ok: false, error: 'RATE_LIMITED' });
      const raw = (payload as { ids?: unknown } | null)?.ids;
      const ids = Array.isArray(raw) ? [...new Set(raw.filter(isUserId))].slice(0, 100) : [];
      if (!accounts) return ack({ ok: true, enabled: false, profiles: [] });
      try {
        const docs = await accounts.lookup(ids);
        ack({ ok: true, enabled: true, profiles: docs.map(toPublic) });
      } catch {
        ack({ ok: false, error: 'ACCOUNTS_UNAVAILABLE' });
      }
    });

    const authed = (ack: Ack): Session | null => {
      if (!session) ack({ ok: false, error: 'UNAUTHENTICATED' });
      return session;
    };

    socket.on('presence:watch', (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s || !bucket.take()) return;
      const ids = Array.isArray((payload as { ids?: unknown } | null)?.ids) ? ((payload as { ids: unknown[] }).ids) : [];
      const online: string[] = [];
      for (const id of ids.slice(0, MAX_WATCH)) {
        if (!isUserId(id) || id === s.userId) continue;
        if (s.watching.size >= MAX_WATCH && !s.watching.has(id)) break;
        s.watching.add(id);
        let set = watchers.get(id);
        if (!set) watchers.set(id, (set = new Set()));
        set.add(s.userId);
        if (sessions.has(id)) online.push(id);
      }
      ack({ ok: true, online });
    });

    socket.on('signal', (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s) return;
      if (!bucket.take()) return ack({ ok: false, error: 'RATE_LIMITED' });
      const p = payload as { to?: unknown; data?: { kind?: unknown } } | null;
      if (!isUserId(p?.to) || !p?.data || typeof p.data !== 'object' || !SIGNAL_KINDS.has(p.data.kind as string)) {
        return ack({ ok: false, error: 'INVALID' });
      }
      if (jsonSize(p.data) > MAX_SIGNAL_BYTES) return ack({ ok: false, error: 'TOO_LARGE' });
      const target = sessions.get(p.to as string);
      if (!target) return ack({ ok: false, error: 'OFFLINE' });
      // The server stamps the authenticated sender; clients never trust a self-declared "from".
      target.socket.emit('signal', { from: s.userId, data: p.data });
      ack({ ok: true });
    });

    /**
     * Server relay: forwards a frame to another online user when a direct
     * connection isn't possible. Nothing is stored or logged. The server stamps
     * the authenticated sender, as with signals.
     */
    socket.on('relay', (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s) return;
      if (!opts.relayMbPerHour) return ack({ ok: false, error: 'DISABLED' });
      if (!relayBucket.take()) return ack({ ok: false, error: 'RATE_LIMITED' });
      const p = payload as { to?: unknown; data?: unknown } | null;
      if (!isUserId(p?.to) || p!.to === s.userId || !p?.data || typeof p.data !== 'object') return ack({ ok: false, error: 'INVALID' });
      const size = relaySize(p.data);
      if (size > MAX_RELAY_BYTES) return ack({ ok: false, error: 'TOO_LARGE' });
      const target = sessions.get(p.to as string);
      if (!target) return ack({ ok: false, error: 'OFFLINE' });
      if (!relayAllowed(s.userId, size)) return ack({ ok: false, error: 'BUDGET' });
      target.socket.emit('relay', { from: s.userId, data: p.data });
      ack({ ok: true });
    });

    socket.on('groups:announce', (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s || !bucket.take()) return;
      const ids = Array.isArray((payload as { groupIds?: unknown } | null)?.groupIds)
        ? (payload as { groupIds: unknown[] }).groupIds
        : [];
      const next = new Set(ids.filter((g): g is string => typeof g === 'string' && GROUP_ID_RE.test(g)).slice(0, MAX_GROUPS));
      for (const g of s.groups) if (!next.has(g)) groupMembers.get(g)?.delete(s.userId);
      for (const g of next) {
        let set = groupMembers.get(g);
        if (!set) groupMembers.set(g, (set = new Set()));
        set.add(s.userId);
        deliverPending(g, s.userId);
      }
      s.groups = next;
      ack({ ok: true });
    });

    socket.on('invite:create', (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s) return;
      if (!inviteLimiter.take(s.userId)) return ack({ ok: false, error: 'RATE_LIMITED' });
      const p = (payload ?? {}) as Record<string, unknown>;
      const preview = parsePreview(p.preview);
      const managers = Array.isArray(p.managers) ? p.managers.filter(isUserId).slice(0, 32) : [];
      const expiresAt = p.expiresAt == null ? null : Number(p.expiresAt);
      const maxUses = p.maxUses == null ? null : Number(p.maxUses);
      if (
        typeof p.groupId !== 'string' ||
        !GROUP_ID_RE.test(p.groupId) ||
        typeof p.token !== 'string' ||
        !TOKEN_RE.test(p.token) ||
        !preview ||
        !p.signedInvite ||
        typeof p.signedInvite !== 'object' ||
        jsonSize(p.signedInvite) > 2048 ||
        (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) ||
        (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000))
      ) {
        return ack({ ok: false, error: 'INVALID' });
      }
      const inv = invites.create({
        token: p.token,
        groupId: p.groupId,
        creatorId: s.userId,
        managers: [...new Set([s.userId, ...managers])],
        signedInvite: p.signedInvite as Record<string, unknown>,
        preview,
        expiresAt,
        maxUses,
      });
      if (!inv) return ack({ ok: false, error: 'DUPLICATE' });
      ack({ ok: true, code: inv.code });
    });

    socket.on('invite:revoke', (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s) return;
      const inv = invites.find(String((payload as { token?: unknown } | null)?.token ?? ''));
      if (!inv) return ack({ ok: false, error: 'NOT_FOUND' });
      if (!inv.managers.includes(s.userId)) return ack({ ok: false, error: 'FORBIDDEN' });
      invites.revoke(inv);
      ack({ ok: true });
    });

    socket.on('invite:preview', (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s || !bucket.take()) return;
      const p = (payload ?? {}) as Record<string, unknown>;
      const inv = invites.find(String(p.token ?? ''));
      const preview = parsePreview(p.preview);
      if (!inv || !preview) return ack({ ok: false, error: 'INVALID' });
      if (!inv.managers.includes(s.userId)) return ack({ ok: false, error: 'FORBIDDEN' });
      invites.updatePreview(inv, preview);
      ack({ ok: true });
    });

    socket.on('invite:join', (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s) return;
      if (!joinLimiter.take(ip)) return ack({ ok: false, error: 'RATE_LIMITED' });
      const p = (payload ?? {}) as Record<string, unknown>;
      const inv = invites.find(String(p.key ?? ''));
      if (!inv) return ack({ ok: false, error: 'NOT_FOUND' });
      const status = invites.status(inv);
      // A person retrying (e.g. after reconnecting) may continue even if the invite has since filled up.
      if (status !== 'active' && !(status === 'used-up' && invites.hasJoined(inv, s.userId))) {
        return ack({ ok: false, error: status.toUpperCase().replace('-', '_') });
      }
      const joinEvent = p.joinEvent as Record<string, unknown> | undefined;
      if (!joinEvent || typeof joinEvent !== 'object' || jsonSize(joinEvent) > 8 * 1024 || joinEvent.author !== s.userId) {
        return ack({ ok: false, error: 'INVALID' });
      }
      const profile = (p.profile && typeof p.profile === 'object' ? p.profile : {}) as Record<string, unknown>;
      if (jsonSize(profile) > 48 * 1024) return ack({ ok: false, error: 'INVALID' });

      invites.consume(inv, s.userId);
      const req: JoinRequest = {
        requestId: randomBytes(12).toString('base64url'),
        groupId: inv.groupId,
        token: inv.token,
        joinerId: s.userId,
        joinEvent,
        profile,
        createdAt: Date.now(),
      };
      invites.addPending(req);
      const online = [...(groupMembers.get(inv.groupId) ?? [])].filter((m) => m !== s.userId);
      for (const m of online) emitTo(m, 'group:join-request', req);
      ack({ ok: true, groupId: inv.groupId, requestId: req.requestId, membersOnline: online.length });
    });

    // A member added the joiner (or rejected the request): stop routing it.
    socket.on('group:join-handled', (payload: unknown, ackFn: unknown) => {
      const ack = ackOf(ackFn);
      const s = authed(ack);
      if (!s) return;
      const p = (payload ?? {}) as Record<string, unknown>;
      if (typeof p.groupId !== 'string' || !s.groups.has(p.groupId)) return ack({ ok: false, error: 'FORBIDDEN' });
      const req = invites.resolvePending(p.groupId, String(p.requestId ?? ''));
      if (!req) return ack({ ok: true, already: true });
      const accepted = p.accepted !== false;
      emitTo(req.joinerId, 'invite:result', {
        groupId: req.groupId,
        accepted,
        by: s.userId,
        reason: accepted ? undefined : str(p.reason, 200) ?? 'rejected',
      });
      ack({ ok: true });
    });

    socket.on('disconnect', () => {
      if (!session || sessions.get(session.userId)?.socket.id !== socket.id) return;
      // Leaving counts as activity: the 7-day countdown starts from now.
      void accounts?.touch([session.userId]).catch(() => {});
      sessions.delete(session.userId);
      for (const id of session.watching) watchers.get(id)?.delete(session.userId);
      for (const g of session.groups) groupMembers.get(g)?.delete(session.userId);
      notifyPresence(session.userId, false);
    });
  });

  // Keep connected users' accounts fresh so long sessions never expire.
  setInterval(() => {
    void accounts?.touch([...sessions.keys()]).catch(() => {});
  }, 30 * 60 * 1000).unref();

  setInterval(() => {
    invites.sweep();
    connectLimiter.sweep();
    lookupLimiter.sweep();
    joinLimiter.sweep();
    inviteLimiter.sweep();
    for (const [id, set] of watchers) if (!set.size) watchers.delete(id);
    for (const [g, set] of groupMembers) if (!set.size) groupMembers.delete(g);
    const now = Date.now();
    for (const [u, b] of relayBudget) if (b.resetAt <= now) relayBudget.delete(u);
  }, 60_000).unref();

  return {
    onlineCount: () => sessions.size,
    isOnline: (userId: string) => sessions.has(userId),
    onlineGroups: () => groupMembers.size,
    inviteCount: () => invites.count(),
    relayStats: () => ({ enabled: opts.relayMbPerHour > 0, mbPerUserPerHour: opts.relayMbPerHour, mbLastHour: Math.round((relayedBytes / 1048576) * 10) / 10 }),
    /** The official Humble chat changed: open apps fetch it again. */
    newsChanged: () => nsp.emit('news:changed'),
    /** Admin reset someone's likes and dislikes: tell them and everyone watching them right away. */
    forgetPush: (userId: string) => push.forgetUser(userId),
    /** Admin gave or took someone's ☕ badge: tell them and everyone watching them right away. */
    supporterChanged(userId: string, on: boolean) {
      const payload = { userId, on };
      emitTo(userId, 'supporter', payload);
      for (const w of watchers.get(userId) ?? []) emitTo(w, 'supporter', payload);
    },
    /** Admin reset someone's PIN: tell their device (only theirs) right away. */
    pinReset(userId: string, at: number) {
      emitTo(userId, 'pin:reset', { at });
    },
    meterReset(userId: string, at: number) {
      const payload = { userId, at };
      emitTo(userId, 'meter:reset', payload);
      for (const w of watchers.get(userId) ?? []) emitTo(w, 'meter:reset', payload);
    },
    /** Admin: tells the device its account was deleted or suspended, then disconnects it. */
    kick(userId: string, reason: 'deleted' | 'banned') {
      const s = sessions.get(userId);
      if (!s) return false;
      s.socket.emit('admin:removed', { reason });
      s.socket.disconnect(true);
      return true;
    },
  };
}
