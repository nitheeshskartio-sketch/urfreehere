import { io, type Socket } from 'socket.io-client';
import { sign, type Identity } from './identity';
import type { UserId } from './types';

export interface IceConfig {
  iceServers: RTCIceServer[];
  iceTransportPolicy: RTCIceTransportPolicy;
  turnEnabled: boolean;
}

export interface SignalData {
  kind: 'offer' | 'answer' | 'ice' | 'connect' | 'bye';
  [key: string]: unknown;
}

export interface JoinRequest {
  requestId: string;
  groupId: string;
  token: string;
  joinerId: UserId;
  joinEvent: Record<string, unknown>;
  profile: Record<string, unknown>;
  createdAt: number;
}

export interface InviteResult {
  groupId: string;
  accepted: boolean;
  by: UserId;
  reason?: string;
}

/** "device-replaced": someone signed in with the login code on another device; this one lost access. */
export type SignalingStatus = 'connecting' | 'online' | 'offline' | 'replaced' | 'missing' | 'banned' | 'signups-closed' | 'device-replaced';

export type AuthMode = 'create' | 'login' | 'resume';

/** Contact and group IDs the server keeps for the next device (no messages). */
export interface AccountLinks {
  contacts: { id: UserId; blocked: boolean }[];
  groups: { id: string; members: UserId[] }[];
}

/** Account as stored on the server (MongoDB): profile and basic details only. */
export interface AccountInfo {
  userId: UserId;
  publicKey: unknown;
  name: string;
  status: string;
  avatar: string | null;
  updatedAt: number;
  /** Likes and dislikes given to this person before this time don't count (admin reset). */
  meterResetAt?: number;
  /** ☕ supporter badge (set by the site admin). */
  supporter?: boolean;
  /** When the admin last reset my PIN (a PIN set before then is removed). */
  pinResetAt?: number;
}

export interface SignalingHandlers {
  onStatus(status: SignalingStatus): void;
  onSignal(from: UserId, data: SignalData): void;
  onPresence(userId: UserId, online: boolean): void;
  onJoinRequest(req: JoinRequest): void;
  onInviteResult(result: InviteResult): void;
  /** Logged in. `account` is null when the server runs without accounts. */
  onAuthed(account: AccountInfo | null, accountsEnabled: boolean, links: AccountLinks | null, discoverable: boolean): void;
  /** A frame relayed by the server from someone we can't reach directly. */
  onRelay(from: UserId, data: unknown): void;
  /** The admin cleared someone's likes and dislikes. */
  onMeterReset(userId: UserId, at: number): void;
  /** The admin reset my PIN. */
  onPinReset(at: number): void;
  /** The admin gave or took someone's ☕ supporter badge (me, or someone I watch). */
  onSupporter(userId: UserId, on: boolean): void;
  /** Mail is waiting in the mailbox. */
  onMail(): void;
  /** The official Humble chat changed. */
  onNews(): void;
}

const BASE: string = import.meta.env.VITE_SIGNALING_URL || '';
const TIMEOUT = 10_000;

/**
 * Connection to the Humble signaling hub. Carries presence, WebRTC
 * handshakes and invitation requests, and relays frames for people who can't
 * connect directly (see relay.ts).
 */
export class ChatSignaling {
  private socket: Socket;
  private watched = new Set<UserId>();
  private groups = new Set<string>();
  private authed = false;
  private replaced = false;
  /** The site admin deleted this account (rather than inactivity). */
  removedByAdmin = false;
  ice: IceConfig | null = null;

  constructor(
    private readonly identity: Identity,
    private readonly handlers: SignalingHandlers,
    private readonly authInfo: () => { mode: AuthMode; profile: unknown; deviceId: string },
  ) {
    this.socket = io(`${BASE}/chat`, {
      autoConnect: false,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10_000,
      timeout: TIMEOUT,
    });
    this.socket.on('connect', () => void this.authenticate());
    this.socket.on('disconnect', () => {
      this.authed = false;
      // Keep "signed in elsewhere" visible instead of a generic offline state.
      if (!this.replaced) handlers.onStatus('offline');
    });
    this.socket.on('connect_error', () => handlers.onStatus('offline'));
    this.socket.on('session:replaced', (p?: { reason?: string }) => {
      this.authed = false;
      this.replaced = true;
      this.socket.io.opts.reconnection = false;
      handlers.onStatus(p?.reason === 'new-device' ? 'device-replaced' : 'replaced');
    });
    this.socket.on('admin:removed', (p: { reason?: string }) => {
      this.authed = false;
      this.replaced = true; // don't report a plain "offline" for the disconnect that follows
      this.socket.io.opts.reconnection = false;
      if (p?.reason === 'banned') return handlers.onStatus('banned');
      this.removedByAdmin = true;
      handlers.onStatus('missing');
    });
    this.socket.on('signal', (p: { from: UserId; data: SignalData }) => handlers.onSignal(p.from, p.data));
    this.socket.on('presence', (p: { userId: UserId; online: boolean }) => handlers.onPresence(p.userId, p.online));
    this.socket.on('group:join-request', (req: JoinRequest) => handlers.onJoinRequest(req));
    this.socket.on('invite:result', (r: InviteResult) => handlers.onInviteResult(r));
    this.socket.on('relay', (p: { from: UserId; data: unknown }) => handlers.onRelay(p.from, p.data));
    this.socket.on('mail:new', () => handlers.onMail());
    this.socket.on('news:changed', () => handlers.onNews());
    this.socket.on('supporter', (p: { userId: UserId; on: boolean }) => {
      if (typeof p?.userId === 'string') handlers.onSupporter(p.userId, p.on === true);
    });
    this.socket.on('pin:reset', (p: { at: number }) => {
      if (Number.isFinite(p?.at)) handlers.onPinReset(p.at);
    });
    this.socket.on('meter:reset', (p: { userId: UserId; at: number }) => {
      if (typeof p?.userId === 'string' && Number.isFinite(p.at)) handlers.onMeterReset(p.userId, p.at);
    });
  }

  get online() {
    return this.authed;
  }

  start() {
    this.replaced = false;
    this.handlers.onStatus('connecting');
    this.socket.io.opts.reconnection = true;
    this.socket.connect();
  }

  /** Reconnect after another tab took over the session. */
  reclaim() {
    this.start();
  }

  private request<T extends Record<string, unknown>>(event: string, payload: unknown): Promise<T> {
    return new Promise((resolve, reject) => {
      this.socket.timeout(TIMEOUT).emit(event, payload, (err: Error | null, res: T & { ok: boolean; error?: string }) => {
        if (err) return reject(new Error('SIGNALING_UNAVAILABLE'));
        if (!res.ok) return reject(new Error(res.error ?? 'FAILED'));
        resolve(res);
      });
    });
  }

  private async authenticate() {
    try {
      const { nonce } = await this.request<{ nonce: string }>('auth:hello', {
        userId: this.identity.userId,
        publicKey: this.identity.publicJwk,
      });
      const signature = await sign(this.identity, `urfree-chat-auth:${nonce}`);
      const res = await this.request<{ ice: IceConfig; account: AccountInfo | null; accounts: boolean; links?: AccountLinks; discoverable?: boolean }>('auth:prove', {
        signature,
        ...this.authInfo(),
      });
      this.ice = res.ice;
      this.authed = true;
      this.handlers.onAuthed(res.account ?? null, !!res.accounts, res.links ?? null, res.discoverable !== false);
      this.handlers.onStatus('online');
      // Restore subscriptions after every (re)connect.
      if (this.watched.size) void this.flushWatch([...this.watched]);
      if (this.groups.size) void this.request('groups:announce', { groupIds: [...this.groups] }).catch(() => {});
    } catch (err) {
      const code = (err as Error).message;
      if (code === 'ACCOUNT_NOT_FOUND') {
        // The account doesn't exist (never created, or removed after inactivity).
        this.socket.io.opts.reconnection = false;
        this.socket.disconnect();
        this.handlers.onStatus('missing');
        return;
      }
      if (code === 'DEVICE_REPLACED') {
        this.socket.io.opts.reconnection = false;
        this.socket.disconnect();
        this.handlers.onStatus('device-replaced');
        return;
      }
      if (code === 'BANNED' || code === 'SIGNUPS_CLOSED') {
        this.socket.io.opts.reconnection = false;
        this.socket.disconnect();
        this.handlers.onStatus(code === 'BANNED' ? 'banned' : 'signups-closed');
        return;
      }
      this.handlers.onStatus('offline');
      // The account service may be starting or briefly unavailable: try again shortly.
      if (code === 'ACCOUNTS_STARTING' || code === 'ACCOUNTS_UNAVAILABLE') {
        window.setTimeout(() => this.socket.connected && void this.authenticate(), 3000);
      }
    }
  }

  async updateProfile(profile: unknown) {
    if (!this.authed) return;
    await this.request('profile:update', { profile }).catch(() => {});
  }

  /** Public profiles from the account directory. `enabled` is false when the server has no accounts. */
  async lookupProfiles(ids: UserId[]): Promise<{ enabled: boolean; profiles: AccountInfo[] }> {
    if (!this.authed || !ids.length) return { enabled: false, profiles: [] };
    try {
      return await this.request<{ enabled: boolean; profiles: AccountInfo[] }>('profile:lookup', { ids });
    } catch {
      return { enabled: false, profiles: [] };
    }
  }

  private async flushWatch(ids: UserId[]) {
    if (!this.authed || !ids.length) return;
    try {
      const { online } = await this.request<{ online: UserId[] }>('presence:watch', { ids });
      const on = new Set(online);
      for (const id of ids) this.handlers.onPresence(id, on.has(id));
    } catch {
      /* retried on reconnect */
    }
  }

  watch(ids: UserId[]) {
    const fresh = ids.filter((id) => id !== this.identity.userId && !this.watched.has(id));
    for (const id of fresh) this.watched.add(id);
    void this.flushWatch(fresh);
  }

  announceGroups(groupIds: string[]) {
    const next = new Set(groupIds);
    const same = next.size === this.groups.size && [...next].every((g) => this.groups.has(g));
    this.groups = next;
    if (!same && this.authed) void this.request('groups:announce', { groupIds: [...next] }).catch(() => {});
  }

  async signal(to: UserId, data: SignalData): Promise<boolean> {
    if (!this.authed) return false;
    try {
      await this.request('signal', { to, data });
      return true;
    } catch {
      return false;
    }
  }

  /** Forwards a frame to another user through the server. False when it couldn't be delivered. */
  async relay(to: UserId, data: unknown): Promise<boolean> {
    if (!this.authed) return false;
    try {
      await this.request('relay', { to, data });
      return true;
    } catch {
      return false;
    }
  }

  createInvite(input: {
    groupId: string;
    token: string;
    signedInvite: Record<string, unknown>;
    preview: Record<string, unknown>;
    managers: UserId[];
    expiresAt: number | null;
    maxUses: number | null;
  }) {
    return this.request<{ code: string }>('invite:create', input);
  }

  revokeInvite(token: string) {
    return this.request('invite:revoke', { token });
  }

  updateInvitePreview(token: string, preview: Record<string, unknown>) {
    return this.request('invite:preview', { token, preview }).catch(() => {});
  }

  joinGroup(key: string, joinEvent: Record<string, unknown>, profile: Record<string, unknown>) {
    return this.request<{ groupId: string; requestId: string; membersOnline: number }>('invite:join', {
      key,
      joinEvent,
      profile,
    });
  }

  joinHandled(groupId: string, requestId: string, accepted: boolean, reason?: string) {
    return this.request('group:join-handled', { groupId, requestId, accepted, reason }).catch(() => {});
  }

 /** Web Push key of this server (VAPID public key). */
  async pushKey(): Promise<string | null> {
    if (!this.authed) return null;
    try {
      return (await this.request<{ key: string }>('push:key', {})).key;
    } catch {
      return null;
    }
  }

  pushSubscribe(sub: unknown) {
    return this.request('push:subscribe', { sub });
  }

  pushUnsubscribe(endpoint: string) {
    return this.request('push:unsubscribe', { endpoint }).catch(() => {});
  }

  /** Someone whose app is closed got a message from me: ask the server to push "X sent you a message". */
  /** React to a post in the official Humble chat (null removes mine). */
  async newsReact(id: string, emoji: string | null): Promise<boolean> {
    if (!this.authed) return false;
    try {
      await this.request('news:react', { id, emoji });
      return true;
    } catch {
      return false;
    }
  }

  /** Leaves a locked message in `to`'s mailbox. Returns its id, or null (with the error code). */
  async mailPut(to: UserId, env: string): Promise<{ id: string } | { error: string }> {
    if (!this.authed) return { error: 'OFFLINE' };
    try {
      return { id: (await this.request<{ id: string }>('mail:put', { to, env })).id };
    } catch (err) {
      return { error: (err as Error).message || 'UNAVAILABLE' };
    }
  }

  /** My waiting mail. */
  async mailFetch(): Promise<{ id: string; from: UserId; env: string; at: number }[]> {
    if (!this.authed) return [];
    try {
      return (await this.request<{ mail: { id: string; from: UserId; env: string; at: number }[] }>('mail:fetch', {})).mail ?? [];
    } catch {
      return [];
    }
  }

  async mailAck(ids: string[]) {
    if (!this.authed || !ids.length) return;
    await this.request('mail:ack', { ids }).catch(() => {});
  }

  /** Link preview from the server (null when there's none). */
  async linkPreview(url: string): Promise<Record<string, unknown> | null> {
    if (!this.authed) return null;
    try {
      return (await this.request<{ preview: Record<string, unknown> | null }>('link:preview', { url })).preview ?? null;
    } catch {
      return null;
    }
  }

  pushNotify(to: UserId, conv: string, group: string | null, mention = false) {
    return this.request('push:notify', { to, conv, group, ...(mention ? { mention: true } : {}) }).catch(() => {});
  }

  /** Members to suggest in "New chat" (discoverable, recently active, not in `exclude`). */
  async suggestPeople(q: string, exclude: UserId[]): Promise<AccountInfo[]> {
    if (!this.authed) return [];
    try {
      return (await this.request<{ profiles: AccountInfo[] }>('directory:suggest', { q, exclude })).profiles ?? [];
    } catch {
      return [];
    }
  }

  setDiscoverable(on: boolean) {
    return this.request('profile:discoverable', { on });
  }

  /** Saves the chat list (contact and group IDs, no messages) for this account's next device. */
  async pushLinks(links: AccountLinks): Promise<boolean> {
    if (!this.authed) return false;
    try {
      await this.request('account:links', links);
      return true;
    } catch {
      return false;
    }
  }

  close() {
    this.socket.removeAllListeners();
    this.socket.disconnect();
  }
}

export interface InviteLookup {
  token: string;
  groupId: string;
  preview: { name: string; description: string; image: string | null; memberCount: number };
  status: 'active' | 'expired' | 'revoked' | 'used-up';
  expiresAt: number | null;
}

export async function lookupInvite(key: string): Promise<InviteLookup> {
  const res = await fetch(`${BASE}/api/chat/invites/${encodeURIComponent(key)}`);
  if (res.status === 404) throw new Error('NOT_FOUND');
  if (res.status === 429) throw new Error('RATE_LIMITED');
  if (!res.ok) throw new Error('UNAVAILABLE');
  return res.json();
}
