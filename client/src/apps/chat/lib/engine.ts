import { db } from './db';
import { goldSeeds } from '../../../ui/avatar/Avatar';
import { setClockFormat } from './time';
import { canonical, randomId, sha256Hex, b64url, fromB64url, base32Decode } from './encoding';
import { TransferCancelled, receiveFile, sendFile } from './files';
import {
  MAX_GROUP_MEMBERS,
  authorKey,
  checkInvite,
  deriveGroup,
  inviteSignable,
  type GroupState,
  type SignedInvite,
} from './groups';
import { createIdentity, identityFromCode, isPublicJwk, keyMatchesId, sign, signable, verify, type Identity } from './identity';
import { AUDIO_TYPES, AUTO_DOWNLOAD_LIMIT, MAX_FILE_SIZE, classify, extOf, imageInfo, isRealImage, isRealVideo, mimeFor, sanitizeName, validateOutgoing, videoInfo, type FileClass } from './media';
import { PeerSession, type ChatSession } from './peer';
import { RelaySession } from './relay';
import { ChatSignaling, lookupInvite, type AccountInfo, type AccountLinks, type AuthMode, type InviteLookup, type JoinRequest, type SignalData, type SignalingStatus } from './signaling';
import { FEED_COOLDOWN_MS, FEEL_COOLDOWN_MS, FEELINGS, FOODS, PET_TYPES, PLAY_COOLDOWN_MS, fullness, type PetAct, type PetActEvent, type PetType } from './pet';
import type {
  ChatEvent,
  Contact,
  ConvId,
  Conversation,
  EventKind,
  FileBody,
  FileTransferState,
  LocationBody,
  PeerStatus,
  Profile,
  PublicJwk,
  ReceiptStatus,
  Reaction,
  SendMode,
  Settings,
  StoredEvent,
  UserId,
  PromiseAnswer,
  PromiseStatus,
  Gesture,
  Meter,
  Spotlight,
  LinkPreview,
} from './types';
import { REACTIONS } from './types';
import { sha256 } from './cryptoCompat';
import { boxKeyFromSeed, isBoxKey, mailboxSupported, open, randomBoxKey, seal, type BoxKey } from './mailbox';

const MAX_SESSIONS = 40;
const MAX_STRANGER_SESSIONS = 6;
const MAX_TEXT = 4000;
const TYPING_TTL = 4500;
/** "Here now": ping every 15 s while a chat is open; it fades 40 s after the last one. */
const HERE_PING_MS = 15_000;
const HERE_TTL_MS = 40_000;
/** My message counts as stuck (shows "Not sent · Retry") after this long without reaching anyone. */
const STUCK_AFTER_MS = 20_000;
/** Pet actions newer than this play live on the other screen; older ones only update its state. */
const PET_LIVE_MS = 60_000;
/** Locked chats lock again after the app has been in the background this long. */
const RELOCK_AFTER_MS = 30_000;
const SYNC_BATCH = 100;
const USER_ID_RE = /^[A-Z2-9]{16}$/;
const CONV_RE = /^(dm:[A-Z2-9]{16}:[A-Z2-9]{16}|g:[A-Za-z0-9_-]{16,40})$/;

export interface LocalInvite {
  token: string;
  code: string;
  groupId: string;
  createdAt: number;
  expiresAt: number | null;
  maxUses: number | null;
  revoked: boolean;
}

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'error' | 'success';
}

export interface ViewOnceSnapshot {
  kind: EventKind;
  author: UserId;
  ts: number;
  body: Record<string, unknown>;
  /** Object URL for an image or file (revoke when the viewer closes). */
  url?: string;
}

/** "signed-out": the login code was used on another device, so this one's data was erased. */
export type EngineStatus = 'loading' | 'onboarding' | 'ready' | 'expired' | 'unsupported' | 'error' | 'signed-out';

/** Failed connection attempts (while the person is online) before showing "can't connect". */
const UNREACHABLE_AFTER = 2;
/** After falling back to the server relay, try a direct connection again this much later. */
const RELAY_RETRY_DIRECT_MS = 30 * 60 * 1000;
export function dmId(a: UserId, b: UserId): ConvId {
  return a < b ? `dm:${a}:${b}` : `dm:${b}:${a}`;
}

function eventSignable(e: Omit<ChatEvent, 'sig'>): string {
  return signable(['urfree-chat-event', e.v, e.id, e.conv, e.author, e.seq, e.ts, e.kind, e.body, e.replyTo]);
}

const rank: Record<ReceiptStatus, number> = { delivered: 1, read: 2 };

/** "Delete for everyone" is allowed this long after sending (plus clock tolerance on receivers). */
export const DELETE_FOR_EVERYONE_MS = 5000;
const DELETE_TOLERANCE_MS = 2000;
/** Kinds that can carry a "Forwarded" count. */
const FORWARDABLE = new Set<EventKind>(['text', 'image', 'file', 'location', 'gif']);
/** The longest delete-for-everyone limit the admin can choose (1 day). */
const MAX_DELETE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** An account must be missing from the directory this long before chats with it are purged. */
const PURGE_AFTER_MISSING_MS = 24 * 60 * 60 * 1000;

/** Real messages (not group operations, reactions or deletions). */
export function isMessage(e: { kind: EventKind }) {
  return e.kind !== 'op' && e.kind !== 'react' && e.kind !== 'delete' && e.kind !== 'mood' && e.kind !== 'skip' && e.kind !== 'promise-reply' && e.kind !== 'meter' && e.kind !== 'edit' && e.kind !== 'spotlight' && e.kind !== 'pet' && e.kind !== 'pet-act' && e.kind !== 'poll-vote';
}

/** Applies text size, spacing and clock settings to the page. */
function applyAppearance(s: Settings) {
  const root = document.documentElement;
  root.dataset.chatText = s.textSize;
  root.dataset.chatDensity = s.density;
  setClockFormat(s.clock);
}

/** Marks a message body as secret or view-once. */
function base64UrlBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)) as Uint8Array<ArrayBuffer>;
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** Messages are removed from every device this long after they were sent. */
export const MESSAGE_LIFETIME_MS = 3 * 24 * 60 * 60 * 1000;
export const POLL_MAX_Q = 300;
export const POLL_MAX_OPTIONS = 12;
export const POLL_MAX_OPTION = 100;
const SITE_BASE: string = import.meta.env.VITE_SIGNALING_URL || '';

/** Sorted, de-duplicated numbers as inclusive ranges: [1,2,3,7] -> [[1,3],[7,7]]. */
function toRanges(nums: number[]): [number, number][] {
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (const n of sorted) {
    const last = out[out.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out;
}

/** The signed event without local state, as sent to peers. */
function stripEvent(e: StoredEvent): ChatEvent {
  return { v: e.v, id: e.id, conv: e.conv, author: e.author, seq: e.seq, ts: e.ts, kind: e.kind, body: e.body, replyTo: e.replyTo, sig: e.sig };
}

/** Plays the full-screen emoji animation (listened to by the chat app). */
/** A post in the official Humble chat. */
export interface NewsPost {
  id: string;
  text: string;
  at: number;
  reactions: Record<string, string[]>;
}

/** A starred message: its own copy, kept on this device after the original expires. */
export interface StarredItem {
  id: string;
  conv: ConvId;
  author: UserId;
  ts: number;
  kind: EventKind;
  starredAt: number;
  text?: string;
  fileId?: string;
  name?: string;
  caption?: string;
  voice?: boolean;
  duration?: number;
  sticker?: boolean;
  missingFile?: boolean;
  gif?: { url: string; width: number; height: number; sticker: boolean };
  location?: { lat: number; lng: number; label?: string };
}

/** A "Send later" message waiting on this device. */
export interface ScheduledMessage {
  id: string;
  conv: ConvId;
  text: string;
  at: number;
  replyTo: string | null;
  mention?: { users: UserId[]; everyone: boolean };
}

/** Shrinks a picture (data URL) to at most `max` pixels wide or tall, as JPEG. */
function shrinkImage(dataUrl: string, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      const ctx = c.getContext('2d');
      if (!ctx) return reject(new Error('canvas'));
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', 0.72));
    };
    img.onerror = () => reject(new Error('image'));
    img.src = dataUrl;
  });
}

/** 75 → "1:15". */
export function fmtSecs(n: number) {
  const t = Math.max(0, Math.round(n));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}

export function emitBlast(emoji: string) {
  window.dispatchEvent(new CustomEvent('urchat:blast', { detail: emoji }));
}

/** A pet event to animate now (on both screens): { conv, author, ts, kind, body }. */
export interface PetSignal {
  conv: string;
  author: string;
  ts: number;
  kind: 'pet' | 'pet-act';
  body: Record<string, unknown>;
}
function emitPet(e: StoredEvent) {
  const detail: PetSignal = { conv: e.conv, author: e.author, ts: e.ts, kind: e.kind as 'pet' | 'pet-act', body: e.body as Record<string, unknown> };
  window.dispatchEvent(new CustomEvent('humble:pet', { detail }));
}

function withMode<T extends Record<string, unknown>>(body: T, mode: SendMode): T {
  if (mode === 'secret') (body as Record<string, unknown>).secret = true;
  if (mode === 'once') (body as Record<string, unknown>).viewOnce = true;
  return body;
}

function sanitizeProfile(p: unknown): Profile | null {
  const o = p as Record<string, unknown> | null;
  if (!o || typeof o.name !== 'string') return null;
  const name = o.name.trim().slice(0, 60);
  if (!name) return null;
  const avatar =
    typeof o.avatar === 'string' &&
    ((o.avatar.startsWith('data:image/') && o.avatar.length <= 60_000) || /^(ill|gen):[a-z0-9-]{1,40}$/i.test(o.avatar))
      ? o.avatar
      : null;
  return {
    name,
    status: typeof o.status === 'string' ? o.status.slice(0, 140) : '',
    avatar,
    birthday: validBirthday(o.birthday),
    boxKey: isBoxKey(o.boxKey) ? o.boxKey : null,
    updatedAt: Number.isFinite(o.updatedAt) ? Number(o.updatedAt) : 0,
  };
}

/** A link preview attached to a text message: limited sizes, http(s) link, small picture. */
function validPreview(v: unknown): boolean {
  const p = v as Record<string, unknown> | null;
  if (!p || typeof p !== 'object') return false;
  if (typeof p.url !== 'string' || p.url.length > 2000 || !/^https?:\/\//i.test(p.url)) return false;
  if (typeof p.title !== 'string' || !p.title.trim() || p.title.length > 200) return false;
  if (p.description !== undefined && (typeof p.description !== 'string' || p.description.length > 300)) return false;
  if (p.site !== undefined && (typeof p.site !== 'string' || p.site.length > 80)) return false;
  if (p.image !== undefined && (typeof p.image !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/.test(p.image) || p.image.length > 60_000)) return false;
  return true;
}

/** A message for previews and notifications: spoilers hidden, formatting marks dropped. */
export function plainPreview(text: string): string {
  return text
    .replace(/\|\|[^|\n]+?\|\|/g, '▒▒▒▒')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/(?<![\p{L}\p{N}*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\p{L}\p{N}*])/gu, '$1')
    .replace(/(?<![\p{L}\p{N}_])_(?!\s)([^_\n]+?)(?<!\s)_(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/(?<![\p{L}\p{N}~])~(?!\s)([^~\n]+?)(?<!\s)~(?![\p{L}\p{N}~])/gu, '$1');
}

/** A single emoji (with skin tone or joiners), nothing else: for any-emoji reactions. */
export function isOneEmoji(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 16 && /\p{Extended_Pictographic}/u.test(v) && !/[\p{L}\p{N}<>\s]/u.test(v);
}

/** "MM-DD" with a real month and day, or null. */
export function validBirthday(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{2}-\d{2}$/.test(v)) return null;
  const [m, d] = v.split('-').map(Number);
  const days = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  return days && d >= 1 && d <= days ? v : null;
}

/** Structural validation for any event received from a peer. */
function validEvent(e: unknown): e is ChatEvent {
  const fx = (e as { body?: Record<string, unknown> } | null)?.body;
  // "Forwarded" count: a whole number, 1–999.
  if (fx && fx.fwd !== undefined && !(Number.isInteger(fx.fwd) && (fx.fwd as number) >= 1 && (fx.fwd as number) <= 999)) return false;
  const x = e as ChatEvent | null;
  if (!x || x.v !== 1 || typeof x.id !== 'string' || x.id.length > 64 || typeof x.conv !== 'string' || !CONV_RE.test(x.conv)) return false;
  if (typeof x.author !== 'string' || !USER_ID_RE.test(x.author)) return false;
  if (!Number.isInteger(x.seq) || x.seq < 1 || x.seq > 1e9) return false;
  if (typeof x.ts !== 'number' || x.ts < 1.6e12 || x.ts > Date.now() + 24 * 3600_000) return false;
  if (typeof x.sig !== 'string' || x.sig.length > 100) return false;
  if (x.replyTo !== null && (typeof x.replyTo !== 'string' || x.replyTo.length > 64)) return false;
  if (!x.body || typeof x.body !== 'object' || Array.isArray(x.body)) return false;
  if (canonical(x.body).length > 64 * 1024) return false;
  // Secret (spoiler) and view-once messages: the only allowed value is true.
  const flags = x.body as Record<string, unknown>;
  if (flags.secret !== undefined && flags.secret !== true) return false;
  if (flags.viewOnce !== undefined && flags.viewOnce !== true) return false;
  const b = x.body as Record<string, unknown>;
  switch (x.kind) {
    case 'text':
      if (typeof b.text !== 'string' || b.text.length === 0 || b.text.length > MAX_TEXT) return false;
      // @mentions (groups): the people mentioned, and @everyone.
      if (b.mentions !== undefined && (!Array.isArray(b.mentions) || b.mentions.length > 64 || !b.mentions.every((u) => typeof u === 'string' && u.length <= 64))) return false;
      if (b.everyone !== undefined && b.everyone !== true) return false;
      if (b.preview !== undefined && !validPreview(b.preview)) return false;
      return true;
    case 'image':
    case 'file': {
      const cls = classify(String(b.name ?? ''));
      if (!cls || (x.kind === 'image' && cls !== 'image') || (cls === 'video' && x.kind !== 'file')) return false;
      if (typeof b.fileId !== 'string' || b.fileId.length > 64) return false;
      // Video: played in the app, with a poster frame shown before it plays.
      if (b.video !== undefined && (b.video !== true || cls !== 'video')) return false;
      if (b.poster !== undefined && (typeof b.poster !== 'string' || !b.poster.startsWith('data:image/') || b.poster.length > 60_000)) return false;
      if ((b.width !== undefined && !(typeof b.width === 'number' && b.width > 0 && b.width < 20_000)) || (b.height !== undefined && !(typeof b.height === 'number' && b.height > 0 && b.height < 20_000))) return false;
      if (!Number.isInteger(b.size) || (b.size as number) < 1 || (b.size as number) > MAX_FILE_SIZE) return false;
      if (typeof b.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(b.sha256)) return false;
      if (b.thumb !== undefined && (typeof b.thumb !== 'string' || !b.thumb.startsWith('data:image/') || b.thumb.length > 12_000)) return false;
      if (b.caption !== undefined && (typeof b.caption !== 'string' || b.caption.length > 1000)) return false;
      // Voice message: an audio file with its length in seconds.
      if (b.voice !== undefined && (b.voice !== true || x.kind !== 'file' || !(extOf(String(b.name)) in AUDIO_TYPES))) return false;
      if (b.duration !== undefined && (typeof b.duration !== 'number' || b.duration < 0 || b.duration > (b.video === true ? 36_000 : 3600))) return false;
      return true;
    }
    case 'location':
      return (
        typeof b.lat === 'number' &&
        typeof b.lng === 'number' &&
        Math.abs(b.lat) <= 90 &&
        Math.abs(b.lng) <= 180 &&
        (b.label === undefined || (typeof b.label === 'string' && b.label.length <= 200)) &&
        (b.accuracy === undefined || (typeof b.accuracy === 'number' && b.accuracy >= 0))
      );
    case 'react':
      return (
        typeof b.target === 'string' && b.target.length <= 64 &&
        (b.r === null || b.r === 'like' || b.r === 'dislike' || b.r === 'love' || b.r === 'broken' || b.r === 'slap' || isOneEmoji(b.r))
      );
    case 'delete':
      return typeof b.target === 'string' && b.target.length <= 64;
    case 'edit':
      return typeof b.target === 'string' && b.target.length <= 64 && typeof b.text === 'string' && b.text.trim().length > 0 && b.text.length <= MAX_TEXT && Object.keys(b).length === 2;
    case 'skip':
    case 'hug':
    case 'slap':
      return Object.keys(b).length === 0;
    case 'knock':
      return x.conv.startsWith('dm:') && Object.keys(b).length === 0;
    case 'poll':
      return (
        x.conv.startsWith('g:') &&
        typeof b.q === 'string' && b.q.trim().length > 0 && b.q.length <= POLL_MAX_Q &&
        Array.isArray(b.options) && b.options.length >= 2 && b.options.length <= POLL_MAX_OPTIONS &&
        b.options.every((o) => typeof o === 'string' && o.trim().length > 0 && o.length <= POLL_MAX_OPTION) &&
        (b.multi === undefined || typeof b.multi === 'boolean')
      );
    case 'poll-vote':
      return (
        x.conv.startsWith('g:') &&
        typeof b.target === 'string' && b.target.length <= 64 &&
        Array.isArray(b.choices) && b.choices.length <= POLL_MAX_OPTIONS &&
        b.choices.every((c) => Number.isInteger(c) && (c as number) >= 0 && (c as number) < POLL_MAX_OPTIONS) &&
        new Set(b.choices).size === b.choices.length &&
        Object.keys(b).length === 2
      );
    case 'pet':
      return x.conv.startsWith('dm:') && (PET_TYPES as readonly unknown[]).includes(b.type) && Object.keys(b).length === 1;
    case 'pet-act':
      if (!x.conv.startsWith('dm:')) return false;
      if (b.a === 'feed') return (FOODS as readonly unknown[]).includes(b.f) && Object.keys(b).length === 2;
      if (b.a === 'feel') return (FEELINGS as readonly unknown[]).includes(b.e) && Object.keys(b).length === 2;
      return b.a === 'play' && Object.keys(b).length === 1;
    case 'spotlight':
      // A message to show at the top until `until` (at most 3 days), or target null to clear it.
      return (
        (b.target === null || (typeof b.target === 'string' && b.target.length <= 64)) &&
        Number.isInteger(b.until) && (b.until as number) >= 0 && (b.until as number) <= x.ts + 3 * 86_400_000 + 60_000 &&
        Object.keys(b).length === 2
      );
    case 'voice':
      return typeof b.code === 'string' && /^MIC-[2-9A-HJ-KMNP-Z]{6}$/.test(b.code) && Object.keys(b).length === 1;
    case 'meter':
      return (
        x.conv.startsWith('dm:') &&
        Number.isInteger(b.likes) && (b.likes as number) >= 0 && (b.likes as number) <= 1e9 &&
        Number.isInteger(b.dislikes) && (b.dislikes as number) >= 0 && (b.dislikes as number) <= 1e9 &&
        Object.keys(b).length === 2
      );
    case 'promise':
      return x.conv.startsWith('dm:') && typeof b.text === 'string' && b.text.trim().length > 0 && b.text.length <= 1000;
    case 'promise-reply':
      return x.conv.startsWith('dm:') && typeof b.target === 'string' && b.target.length <= 64 && (b.answer === 'yes' || b.answer === 'no' || b.answer === 'cancel');
    case 'mood':
      // One emoji (possibly with modifiers), or null to clear it.
      return b.e === null || (typeof b.e === 'string' && b.e.length <= 16 && /\p{Extended_Pictographic}/u.test(b.e) && !/[\p{L}\p{N}<>]/u.test(b.e));
    case 'gif':
      return (
        typeof b.id === 'string' &&
        b.id.length <= 64 &&
        typeof b.url === 'string' &&
        b.url.length <= 600 &&
        /^https:\/\/(media\d*|i)\.giphy\.com\//.test(b.url) &&
        Number.isFinite(b.width) &&
        Number.isFinite(b.height) &&
        (b.width as number) > 0 &&
        (b.width as number) <= 2000 &&
        (b.height as number) > 0 &&
        (b.height as number) <= 2000 &&
        (b.title === undefined || (typeof b.title === 'string' && b.title.length <= 120))
      );
    case 'op':
      return x.conv.startsWith('g:') && typeof b.op === 'string';
    default:
      return false;
  }
}

interface FileRequest {
  rid: string;
  fileId: string;
  conv: ConvId;
  peer: UserId;
  tried: Set<UserId>;
  abort: AbortController;
}

/**
 * The chat engine: identity, storage, connections, sync and groups. UI
 * components read state from it and re-render when `version` changes.
 *
 * Delivery model:
 *  - Every message is a signed event with a per-author sequence number.
 *  - Live: new events are pushed to every connected participant.
 *  - Catch-up: whenever two participants connect they exchange "state
 *    vectors" and send each other whatever is missing. In groups any member
 *    can pass on missed messages; signatures prevent tampering.
 *  - Nothing goes through the server, so a message to someone offline waits
 *    (marked "waiting") until you're both online.
 */
/** How many of my own stickers, favourites and recent stickers are kept (on this device). */
const MAX_MY_STICKERS = 150;
const MAX_STICKER_FAVS = 60;
const MAX_STICKER_RECENT = 16;

/** The key a GIPHY sticker is saved under in My stickers, favourites and recent ("gif:{…}"). */
export function gifStickerKey(g: { id: string; url: string; width: number; height: number }): string {
  return `gif:${JSON.stringify({ id: g.id, url: g.url, width: Math.round(g.width), height: Math.round(g.height) })}`;
}

export class ChatEngine {
  status: EngineStatus = 'loading';
  /** Random ID of this browser profile, so the server can tell devices apart (tabs share it). */
  private deviceId = '';
  /**
   * On a device signed in with the login code: messages from before this time
   * stay hidden (the new device starts fresh, even when peers sync old history).
   */
  private historyStart = 0;
  /** Groups restored from the server's chat list, with members to fetch the group from, until it's confirmed. */
  private restoredGroups = new Map<string, UserId[]>();
  private linksTimer: number | undefined;
  private lastLinks = '';
  /** Browser features that are missing when status is "unsupported". */
  unsupportedReason: string[] = [];
  /** Listed in other people's "People on Humble" suggestions. */
  discoverable = true;
  /** Whether the server keeps accounts (MongoDB configured). */
  accountsEnabled = false;
  /** Show the "save your login code" prompt once after sign-up. */
  showLoginCode = false;
  private authMode: AuthMode = 'resume';
  private registered = false;
  private loginWaiter: ((r: 'found' | 'not-found' | 'offline') => void) | null = null;
  /** Public keys from the account directory, verified against the user ID. */
  private directoryKeys = new Map<UserId, PublicJwk>();
  net: SignalingStatus = 'connecting';
  /** Set when the server refuses this account: suspended by the admin, or sign-ups paused. */
  blocked: 'banned' | 'signups-closed' | null = null;
  /** The account was deleted by the site admin (not removed for inactivity). */
  removedByAdmin = false;
  identity: Identity | null = null;
  profile: Profile | null = null;
  settings: Settings = {
    enterToSend: true,
    desktopNotifications: false,
    notificationPreview: true,
    notificationSound: true,
    textSize: 'md',
    density: 'comfortable',
    clock: 'auto',
    idleLock: true,
    linkPreviews: true,
    seasonal: true,
  };

  contacts = new Map<UserId, Contact>();
  profiles = new Map<UserId, Profile>();
  convs = new Map<ConvId, Conversation>();
  groups = new Map<string, GroupState>();
  presence = new Map<UserId, boolean>();
  sessions = new Map<UserId, ChatSession>();
  /** Peers we couldn't reach directly: use the server relay until this time, then try direct again. */
  private relayPreferred = new Map<UserId, number>();
  typing = new Map<ConvId, Map<UserId, number>>();
  /** Who has this chat open right now (from their "here" pings), until when. */
  here = new Map<ConvId, Map<UserId, number>>();
  /** Every edit of a message (oldest first), for "edited" → history. */
  private editHistory = new Map<string, { author: UserId; text: string; ts: number }[]>();
  /** Forwarding: how many times what I'm sending now was forwarded (set while forwarding). */
  private fwdTag: number | null = null;
  /** Contacts I verified in person: their safety code at that time. */
  private verified = new Map<UserId, string>();
  private safetyCodes = new Map<string, string>();
  /** ☕ supporters, as the account directory says (never from someone's own profile). */
  private supporters = new Set<UserId>();
  /** The official Humble chat. */
  news: NewsPost[] = [];
  newsSeenAt = 0;
  /** Poll votes: poll id → voter → their current choices (latest wins). */
  pollVotes = new Map<string, Map<UserId, { choices: number[]; ts: number }>>();
  /** The shared pet per direct chat (latest choice wins), and what both people did with it. */
  pets = new Map<ConvId, { type: PetType; author: UserId; ts: number; since: number }>();
  petActs = new Map<ConvId, PetActEvent[]>();
  /** Latest spotlight per chat. */
  spotlights = new Map<ConvId, Spotlight>();
  /** Locked chats opened with the PIN in this session; locked again when the app is left. */
  unlocked = new Set<ConvId>();
  /** Files I'm sending: per request, bytes sent so far. */
  uploads = new Map<string, Map<string, { peer: UserId; sent: number; total: number; abort: AbortController }>>();
  transfers = new Map<string, FileTransferState>();
  invites = new Map<string, LocalInvite[]>();
  toasts: Toast[] = [];
  activeConv: ConvId | null = null;

  private events = new Map<ConvId, StoredEvent[]>();
  /** message id -> reactions by author (latest wins) */
  private reactions = new Map<string, Map<UserId, { r: Reaction | null; ts: number }>>();
  /** message id -> who deleted it for everyone, and when */
  private revocations = new Map<string, { author: UserId; ts: number }>();
  /** message id -> latest edit (text) from whoever sent it; only the message's author counts */
  private edits = new Map<string, { author: UserId; text: string; ts: number }>();
  /** promise id -> answers received (the first valid one counts) */
  private promiseReplies = new Map<string, { author: UserId; answer: PromiseAnswer; ts: number }[]>();
  /** conversation -> time of the other person's emoji I've already seen animate */
  private moodSeen = new Map<ConvId, number>();
  /** conversation -> running like/dislike totals each person published, in order (totals only grow) */
  private meters = new Map<ConvId, Map<UserId, (Meter & { ts: number })[]>>();
  /** conversation -> author -> message numbers that expired elsewhere (we never had them) */
  private expiredSeqs = new Map<ConvId, Map<UserId, [number, number][]>>();
  /** person -> admin reset time: likes and dislikes they received before it don't count */
  private meterResets = new Map<UserId, number>();
  /** Taps not published yet: bundled into one event shortly after the last tap. */
  private meterPending = new Map<UserId, Meter>();
  private meterTimers = new Map<UserId, number>();
  /** conversation -> emoji each person set for it (latest wins) */
  private moods = new Map<ConvId, Map<UserId, { e: string | null; ts: number }>>();
  private missingSince = new Map<UserId, number>();
  /** Text typed but not sent, per chat (this device only). */
  private drafts = new Map<ConvId, string>();
  private draftTimer: number | undefined;
  /** Messages I starred, with their own copy of the content (kept after messages expire). */
  starred: StarredItem[] = [];
  /** A message to scroll to when its chat opens (from Starred messages). */
  pendingJump: { conv: ConvId; id: string } | null = null;
  /** Stickers I made from my photos (data URLs, this device only, newest first). */
  myStickers: string[] = [];
  /** ⭐ favourite stickers (my own, saved ones and GIPHY stickers), newest first. */
  stickerFavs: string[] = [];
  /** Stickers I sent lately, newest first. */
  stickerRecent: string[] = [];
  /** "Send later" messages waiting on this device (sent when due while the app is open). */
  scheduled: ScheduledMessage[] = [];
  /** How long after sending I can still delete for everyone (site setting, default 1 hour). */
  deleteWindowMs = 60 * 60 * 1000;
  /** Messages are removed 3 days after they're sent. The site admin can switch it off (site setting `messageExpiry`). */
  expiryOn = true;
  /** Accounts found deleted from the directory: left out of every group (see deriveGroup). */
  private goneUsers = new Set<UserId>();
  private byId = new Map<string, StoredEvent>();
  private byFile = new Map<string, StoredEvent>();
  private seqs = new Map<ConvId, Map<UserId, Set<number>>>();
  private mySeq = new Map<ConvId, number>();
  private held = new Map<ConvId, ChatEvent[]>();
  private haveFiles = new Set<string>();
  private fileUrls = new Map<string, string>();
  private fileRequests = new Map<string, FileRequest>();
  private receiptQueue = new Map<UserId, { id: string; conv: ConvId; status: ReceiptStatus }[]>();
  private reconnect = new Map<UserId, { attempts: number; timer?: number }>();
  private lastConnectAsk = new Map<UserId, number>();
  private typingSent = new Map<ConvId, number>();
  private provisional = new Set<ConvId>();
  private groupLocks = new Map<string, Promise<void>>();
  private signaling: ChatSignaling | null = null;
  private listeners = new Set<() => void>();
  private writeQueue = new Map<string, { store: 'events' | 'convs' | 'contacts'; value: unknown }>();
  private writeTimer: number | undefined;
  private notifyQueued = false;
  private toastSeq = 0;
  version = 0;

  // ------------------------------------------------------------------ store

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getVersion = () => this.version;

  private notify() {
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    queueMicrotask(() => {
      this.notifyQueued = false;
      this.version++;
      for (const l of this.listeners) l();
    });
  }

  toast(text: string, tone: Toast['tone'] = 'info') {
    const t = { id: ++this.toastSeq, text, tone };
    this.toasts = [...this.toasts, t].slice(-3);
    this.notify();
    window.setTimeout(() => this.dismissToast(t.id), tone === 'error' ? 6000 : 3500);
  }

  dismissToast(id: number) {
    this.toasts = this.toasts.filter((t) => t.id !== id);
    this.notify();
  }

  private queueWrite(store: 'events' | 'convs' | 'contacts', key: string, value: unknown) {
    this.writeQueue.set(`${store}:${key}`, { store, value });
    if (this.writeTimer === undefined) this.writeTimer = window.setTimeout(() => void this.flushWrites(), 60);
  }

  private async flushWrites() {
    window.clearTimeout(this.writeTimer);
    this.writeTimer = undefined;
    const batch = [...this.writeQueue.values()];
    this.writeQueue.clear();
    for (const store of ['events', 'convs', 'contacts'] as const) {
      await db.putMany(store, batch.filter((b) => b.store === store).map((b) => b.value)).catch(() => {
        this.toast('Could not save to this device. Storage may be full.', 'error');
      });
    }
  }

  private saveConv(c: Conversation) {
    this.convs.set(c.id, c);
    this.queueWrite('convs', c.id, c);
  }

  private saveContact(c: Contact) {
    this.contacts.set(c.userId, c);
    this.queueWrite('contacts', c.userId, c);
    this.queueLinks();
  }

  // ------------------------------------------------------------ chat list

  /** Who I chat with (IDs only), kept on the server so a device signed in with the login code can rebuild the list. */
  private currentLinks(): AccountLinks {
    const contacts = [...this.contacts.values()]
      .filter((c) => c.userId !== this.me && (c.state === 'contact' || c.state === 'blocked'))
      .map((c) => ({ id: c.userId, blocked: c.state === 'blocked' }))
      .slice(0, 1000);
    const groups = new Map<string, UserId[]>(this.restoredGroups);
    for (const g of this.groups.values()) if (g.members.has(this.me) && !g.deleted) groups.set(g.groupId, [...g.members.keys()].filter((m) => m !== this.me));
    for (const g of this.groups.values()) if (g.deleted || (g.valid && !g.members.has(this.me) && !this.restoredGroups.has(g.groupId))) groups.delete(g.groupId);
    return { contacts, groups: [...groups].slice(0, 300).map(([id, members]) => ({ id, members: members.slice(0, 64) })) };
  }

  private queueLinks(delay = 3000) {
    if (!this.identity || this.status === 'signed-out') return;
    window.clearTimeout(this.linksTimer);
    this.linksTimer = window.setTimeout(() => void this.pushLinks(), delay);
  }

  private async pushLinks() {
    const links = this.currentLinks();
    const key = JSON.stringify(links);
    if (key === this.lastLinks || !this.signaling?.online) return;
    if (await this.signaling.pushLinks(links)) this.lastLinks = key;
  }

  private saveRestoredGroups() {
    void db.put('kv', Object.fromEntries(this.restoredGroups), 'restoredGroups');
  }

  /**
   * Signed in with the login code on a new device: rebuild the chat list from
   * the server (contacts and groups only). Earlier messages stay hidden.
   */
  private async restoreLinks(links: AccountLinks | null) {
    this.historyStart = Date.now();
    await db.put('kv', this.historyStart, 'historyStart');
    if (!links) return;
    for (const c of links.contacts) {
      if (c.id === this.me || this.contacts.has(c.id)) continue;
      if (c.blocked) this.saveContact({ userId: c.id, state: 'blocked', addedAt: Date.now() });
      else this.ensureDm(c.id, 'contact');
    }
    for (const g of links.groups) {
      const id = `g:${g.id}`;
      if (this.convs.has(id)) continue;
      this.saveConv({ id, type: 'group', groupId: g.id, pinned: false, muted: false, archived: false, unread: 0, lastTs: Date.now(), createdAt: Date.now() });
      this.provisional.add(id);
      this.restoredGroups.set(g.id, g.members);
    }
    this.saveRestoredGroups();
    this.refreshWatch();
  }

  // ------------------------------------------------------------- lifecycle

  async init() {
    const missing: string[] = [];
    if (!('RTCPeerConnection' in window)) missing.push('WebRTC');
    if (!window.indexedDB) missing.push('IndexedDB storage');
    if (!crypto?.getRandomValues) missing.push('secure random numbers');
    if (missing.length) {
      this.unsupportedReason = missing;
      this.status = 'unsupported';
      return this.notify();
    }
    try {
      this.identity = (await db.get<Identity>('kv', 'identity')) ?? null;
      this.deviceId = (await db.get<string>('kv', 'deviceId')) ?? '';
      this.historyStart = (await db.get<number>('kv', 'historyStart')) ?? 0;
      for (const [k, v] of Object.entries((await db.get<Record<string, number>>('kv', 'meterResets')) ?? {})) this.meterResets.set(k, v);
      for (const [conv, byAuthor] of Object.entries((await db.get<Record<string, Record<string, [number, number][]>>>('kv', 'expiredSeqs')) ?? {})) {
        this.expiredSeqs.set(conv, new Map(Object.entries(byAuthor)));
      }
      for (const [k, v] of Object.entries((await db.get<Record<string, number>>('kv', 'moodSeen')) ?? {})) this.moodSeen.set(k, v);
      for (const [k, v] of Object.entries((await db.get<Record<string, UserId[]>>('kv', 'restoredGroups')) ?? {})) {
        this.restoredGroups.set(k, v);
        this.provisional.add(`g:${k}`);
      }
      if (!this.deviceId) {
        this.deviceId = randomId(18);
        await db.put('kv', this.deviceId, 'deviceId');
      }
      this.profile = (await db.get<Profile>('kv', 'profile')) ?? null;
      this.settings = { ...this.settings, ...((await db.get<Settings>('kv', 'settings')) ?? {}) };
      applyAppearance(this.settings);
      // Only an account the server confirmed it stored counts. (An older "registered" flag could be
      // set while the server ran without MongoDB; such devices simply register again.)
      this.registered = (await db.get<boolean>('kv', 'accountConfirmed')) ?? false;
      for (const [k, v] of Object.entries((await db.get<Record<string, number>>('kv', 'missingSince')) ?? {})) this.missingSince.set(k, v);
      for (const id of (await db.get<UserId[]>('kv', 'goneUsers')) ?? []) this.goneUsers.add(id);
      this.expiryOn = (await db.get<boolean>('kv', 'expiryOn')) ?? true;
      this.deleteWindowMs = (await db.get<number>('kv', 'deleteWindowMs')) ?? this.deleteWindowMs;
      for (const [k, v] of Object.entries((await db.get<Record<string, string>>('kv', 'verified')) ?? {})) this.verified.set(k, v);
      this.newsSeenAt = (await db.get<number>('kv', 'newsSeenAt')) ?? 0;
      this.scheduled = (await db.get<ScheduledMessage[]>('kv', 'scheduled')) ?? [];
      this.myStickers = (await db.get<string[]>('kv', 'myStickers')) ?? [];
      this.stickerFavs = (await db.get<string[]>('kv', 'stickerFavs')) ?? [];
      this.stickerRecent = (await db.get<string[]>('kv', 'stickerRecent')) ?? [];
      this.starred = (await db.get<StarredItem[]>('kv', 'starred')) ?? [];
      for (const [k, v] of Object.entries((await db.get<Record<string, string>>('kv', 'drafts')) ?? {})) if (v) this.drafts.set(k, v);
      for (const c of await db.getAll<Contact>('contacts')) this.contacts.set(c.userId, c);
      for (const c of await db.getAll<Conversation>('convs')) this.convs.set(c.id, c);
      for (const [k, v] of Object.entries((await db.get<Record<string, Profile>>('kv', 'profiles')) ?? {})) this.profiles.set(k, v);
      for (const [k, v] of Object.entries((await db.get<Record<string, number>>('kv', 'seqs')) ?? {})) this.mySeq.set(k, v);
      for (const [k, v] of Object.entries((await db.get<Record<string, LocalInvite[]>>('kv', 'invites')) ?? {})) this.invites.set(k, v);
      for (const [k, v] of Object.entries((await db.get<Record<string, { id: string; conv: ConvId; status: ReceiptStatus }[]>>('kv', 'receipts')) ?? {}))
        this.receiptQueue.set(k, v);
      for (const k of await db.keys('files')) this.haveFiles.add(String(k));
      const all = await db.getAll<StoredEvent>('events');
      all.sort((a, b) => a.ts - b.ts);
      for (const e of all) this.index(e);
      // Message numbers that expired on other devices count as received.
      for (const [conv, byAuthor] of this.expiredSeqs) {
        let authors = this.seqs.get(conv);
        if (!authors) this.seqs.set(conv, (authors = new Map()));
        for (const [author, ranges] of byAuthor) {
          let set = authors.get(author);
          if (!set) authors.set(author, (set = new Set()));
          for (const [a, b] of ranges) for (let n = a; n <= b; n++) set.add(n);
        }
      }
      this.expireOld();
      window.setInterval(() => this.expireOld(), 5 * 60 * 1000);
      for (const conv of this.convs.values()) if (conv.groupId) await this.rederive(conv.groupId);
    } catch (err) {
      console.error(err);
      this.status = 'error';
      return this.notify();
    }
    if (!this.identity || !this.profile) {
      this.status = 'onboarding';
      return this.notify();
    }
    this.status = 'ready';
    this.authMode = this.registered ? 'resume' : 'create';
    this.notify();
    this.start();
  }

  async createProfile(profile: Omit<Profile, 'updatedAt'>) {
    const identity = this.identity ?? (await createIdentity());
    const full: Profile = { ...profile, name: profile.name.trim().slice(0, 60), status: profile.status.trim().slice(0, 140), updatedAt: Date.now() };
    await db.put('kv', identity, 'identity');
    await db.put('kv', full, 'profile');
    this.identity = identity;
    this.profile = full;
    this.status = 'ready';
    this.authMode = 'create';
    this.showLoginCode = !!identity.loginCode;
    this.notify();
    this.restartSignaling();
  }

  /**
   * Signs in with a login code: recreates the keys, then asks the server for
   * the account. 'found' restores the profile; 'not-found' means the account
   * doesn't exist (or was removed after inactivity) and a profile can be set up
   * again with the same code.
   */
  async loginWithCode(code: string): Promise<'found' | 'not-found' | 'offline'> {
    const identity = await identityFromCode(code);
    this.identity = identity;
    this.authMode = 'login';
    const result = new Promise<'found' | 'not-found' | 'offline'>((resolve) => {
      this.loginWaiter = resolve;
      window.setTimeout(() => {
        if (this.loginWaiter === resolve) {
          this.loginWaiter = null;
          resolve('offline');
        }
      }, 15_000);
    });
    this.restartSignaling();
    return result;
  }

  /** Re-creates a removed account with the profile stored on this device. */
  reactivate() {
    this.authMode = 'create';
    this.status = 'ready';
    this.notify();
    this.restartSignaling();
  }

  dismissLoginCode() {
    this.showLoginCode = false;
    this.notify();
  }

  /** Try connecting again (e.g. after the admin reopened sign-ups). */
  retryConnection() {
    this.blocked = null;
    this.notify();
    this.restartSignaling();
  }

  private restartSignaling() {
    this.signaling?.close();
    this.signaling = null;
    this.start();
  }

  private async onAuthed(account: AccountInfo | null, enabled: boolean, links: AccountLinks | null = null) {
    this.accountsEnabled = enabled;
    if (account?.meterResetAt && this.identity) this.setMeterReset(this.identity.userId, account.meterResetAt);
    if (account?.pinResetAt) this.applyPinReset(account.pinResetAt);
    if (this.identity) this.setSupporter(this.identity.userId, !!account?.supporter);
    void this.fetchNews();
    let loginDone: ((r: 'found') => void) | null = null;
    if (this.authMode === 'login') {
      const waiter = this.loginWaiter;
      this.loginWaiter = null;
      loginDone = waiter;
      const profile = account ? sanitizeProfile(account) : null;
      if (!profile) {
        // Nothing to restore (no account, or the server keeps none): set up a profile.
        this.signaling?.close();
        this.signaling = null;
        waiter?.('not-found');
        return;
      }
      this.profile = profile;
      await db.put('kv', this.identity, 'identity');
      await db.put('kv', profile, 'profile');
    } else if (account && this.profile) {
      // Profile changed on another device: adopt the newer one.
      const remote = sanitizeProfile(account);
      if (remote && remote.updatedAt > this.profile.updatedAt) {
        this.profile = remote;
        await db.put('kv', remote, 'profile');
      }
    }
    if (account && !this.registered) {
      this.registered = true;
      await db.put('kv', true, 'accountConfirmed');
    }
    const wasLogin = this.authMode === 'login';
    // Without a confirmed account (server running without MongoDB) keep registering on each login.
    this.authMode = this.registered ? 'resume' : 'create';
    if (wasLogin) {
      await this.restoreLinks(links);
      this.status = 'ready';
      this.ensureSelfChat();
    }
    this.queueLinks(0);
    this.notify();
    if (wasLogin) loginDone?.('found');
    void this.refreshDirectory();
    void this.syncPush();
  }

  private onAccountMissing() {
    if (this.authMode === 'login') {
      const waiter = this.loginWaiter;
      this.loginWaiter = null;
      this.signaling?.close();
      this.signaling = null;
      waiter?.('not-found');
      return;
    }
    // My account was removed (e.g. 7 days without activity).
    this.signaling?.close();
    this.signaling = null;
    for (const s of [...this.sessions.values()]) s.close('expired');
    this.status = 'expired';
    this.notify();
  }

  // ------------------------------------------------------------- directory

  /**
   * Members I could start a chat with: discoverable accounts I have no chat
   * with yet. Each key is checked against its chat ID before it's trusted.
   */
  async suggestPeople(q = ''): Promise<{ userId: UserId; name: string; status: string; avatar: string | null }[]> {
    const exclude = [...this.contacts.keys()];
    const list = await this.signaling?.suggestPeople(q, exclude) ?? [];
    const out: { userId: UserId; name: string; status: string; avatar: string | null }[] = [];
    for (const p of list) {
      if (p.userId === this.me || this.contacts.has(p.userId) || !(await keyMatchesId(p.publicKey, p.userId))) continue;
      this.directoryKeys.set(p.userId, p.publicKey as PublicJwk);
      out.push({ userId: p.userId, name: p.name, status: p.status, avatar: p.avatar });
    }
    return out;
  }

  async setDiscoverable(on: boolean) {
    if (!this.signaling?.online) throw new Error("You're offline. Try again when you're connected.");
    await this.signaling.setDiscoverable(on);
    this.discoverable = on;
    this.notify();
  }

  /** Looks up chat IDs in the account directory and remembers verified names, pictures and keys. */
  async lookupUsers(ids: UserId[]): Promise<{ enabled: boolean; found: Set<UserId> }> {
    const found = new Set<UserId>();
    const res = await this.signaling?.lookupProfiles(ids.filter((id) => id !== this.me));
    if (!res) return { enabled: false, found };
    for (const p of res.profiles) {
      // The ID is derived from the key, so the server can't hand out a wrong key unnoticed.
      if (!(await keyMatchesId(p.publicKey, p.userId))) continue;
      found.add(p.userId);
      this.setSupporter(p.userId, !!p.supporter, true);
      this.directoryKeys.set(p.userId, p.publicKey as PublicJwk);
      this.setMeterReset(p.userId, p.meterResetAt);
      this.setProfile(p.userId, p);
      const c = this.contacts.get(p.userId);
      if (c && !c.pub) this.saveContact({ ...c, pub: p.publicKey as PublicJwk });
    }
    if (res.enabled) void this.noteMissing(ids.filter((id) => id !== this.me), found);
    return { enabled: res.enabled, found };
  }

  private async refreshDirectory() {
    const ids = [...this.relevantPeers()];
    for (let i = 0; i < ids.length; i += 100) await this.lookupUsers(ids.slice(i, i + 100));
  }

  private start() {
    if (!this.identity) return;
    if (this.status === 'ready') this.ensureSelfChat();
    if (this.signaling) return;
    this.signaling = new ChatSignaling(
      this.identity,
      {
      onAuthed: (account, enabled, links, discoverable) => {
        this.discoverable = discoverable;
        void this.onAuthed(account, enabled, links);
      },
      onStatus: (s) => {
        if (s === 'missing') {
          this.removedByAdmin = !!this.signaling?.removedByAdmin;
          return this.onAccountMissing();
        }
        if (s === 'device-replaced') return void this.signedInElsewhere();
        if (s === 'banned' || s === 'signups-closed') {
          this.blocked = s;
          this.net = 'offline';
          const waiter = this.loginWaiter;
          this.loginWaiter = null;
          waiter?.('offline');
          for (const sess of [...this.sessions.values()]) sess.close('expired');
          this.notify();
          return;
        }
        this.blocked = null;
        this.net = s;
        if (s === 'online') {
          this.refreshWatch();
          this.announceGroups();
          void this.resendPendingJoins();
          // Mailbox: publish my key, collect what's waiting, leave what I couldn't send.
          void this.ensureBoxKey().then(() => {
            void this.fetchMail();
            void this.mailPending();
          });
        }
        if (s === 'replaced') for (const sess of [...this.sessions.values()]) sess.close('replaced');
        this.notify();
      },
      onSignal: (from, data) => void this.onSignal(from, data),
      onPresence: (userId, online) => this.onPresence(userId, online),
      onJoinRequest: (req) => void this.onJoinRequest(req),
      onInviteResult: (r) => this.onInviteResult(r.groupId, r.accepted, r.by, r.reason),
      onRelay: (from, data) => this.onRelay(from, data),
      onMeterReset: (userId, at) => this.setMeterReset(userId, at),
      onPinReset: (at) => this.applyPinReset(at),
      onSupporter: (userId, on) => this.setSupporter(userId, on),
      onMail: () => void this.fetchMail(),
      onNews: () => void this.fetchNews(),
      },
      () => ({ mode: this.authMode, profile: this.profile, deviceId: this.deviceId }),
    );
    this.signaling.start();
    if (this.listenersAttached) return;
    this.listenersAttached = true;
    // Re-check contacts in the account directory (names, pictures, removed accounts).
    window.setInterval(() => void this.refreshDirectory(), 6 * 60 * 60 * 1000);
    // "Send later": check every 15 s for messages that are due.
    window.setInterval(() => void this.sendDue(), 15_000);
    window.setTimeout(() => void this.sendDue(), 3000);
    // Site switches that change how the app works (auto-delete after 3 days).
    void this.refreshSiteSettings();
    window.setInterval(() => void this.refreshSiteSettings(), 30 * 60 * 1000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.activeConv) this.markRead(this.activeConv);
      if (document.visibilityState === 'hidden') {
        void this.flushWrites();
        this.hiddenAt = Date.now();
      } else if (this.hiddenAt && Date.now() - this.hiddenAt > RELOCK_AFTER_MS) {
        // Away for a while: locked chats need the PIN again. (Short trips, like
        // picking a photo, don't count.)
        this.relockChats();
      }
      this.sendHere();
    });
    // "Here now" pings while a chat is open, and muted-until timers.
    window.setInterval(() => this.sendHere(true), HERE_PING_MS);
    window.setInterval(() => this.checkMutes(), 30_000);
    this.checkMutes();
    window.addEventListener('pagehide', () => void this.flushWrites());
  }

  private listenersAttached = false;
  private hiddenAt = 0;

  /** Take the session back after another tab replaced this one. */
  reclaim() {
    this.signaling?.reclaim();
  }

  // --------------------------------------------------------------- indexes

  private index(e: StoredEvent) {
    if (this.byId.has(e.id)) return;
    this.byId.set(e.id, e);
    let list = this.events.get(e.conv);
    if (!list) this.events.set(e.conv, (list = []));
    // Keep chronological order (events mostly arrive in order).
    let i = list.length;
    while (i > 0 && list[i - 1].ts > e.ts) i--;
    list.splice(i, 0, e);
    let authors = this.seqs.get(e.conv);
    if (!authors) this.seqs.set(e.conv, (authors = new Map()));
    let set = authors.get(e.author);
    if (!set) authors.set(e.author, (set = new Set()));
    set.add(e.seq);
    if ((e.kind === 'image' || e.kind === 'file') && !e.local.deleted) this.byFile.set((e.body as unknown as FileBody).fileId, e);
    if (this.identity && e.author === this.identity.userId) {
      this.mySeq.set(e.conv, Math.max(this.mySeq.get(e.conv) ?? 0, e.seq));
    }
    const b = e.body as Record<string, unknown>;
    if (e.kind === 'react' && !e.local.deleted) {
      let m = this.reactions.get(String(b.target));
      if (!m) this.reactions.set(String(b.target), (m = new Map()));
      const cur = m.get(e.author);
      if (!cur || cur.ts <= e.ts) m.set(e.author, { r: (b.r as Reaction | null) ?? null, ts: e.ts });
    } else if (e.kind === 'edit' && !e.local.deleted) {
      const cur = this.edits.get(String(b.target));
      if (!cur || cur.ts <= e.ts) this.edits.set(String(b.target), { author: e.author, text: String(b.text), ts: e.ts });
      const hist = this.editHistory.get(String(b.target)) ?? [];
      if (!hist.some((h) => h.ts === e.ts && h.text === b.text)) {
        hist.push({ author: e.author, text: String(b.text), ts: e.ts });
        hist.sort((x, y) => x.ts - y.ts);
        this.editHistory.set(String(b.target), hist);
      }
    } else if (e.kind === 'promise-reply' && !e.local.deleted) {
      const list = this.promiseReplies.get(String(b.target)) ?? [];
      list.push({ author: e.author, answer: b.answer as PromiseAnswer, ts: e.ts });
      this.promiseReplies.set(String(b.target), list);
    } else if (e.kind === 'meter' && !e.local.deleted) {
      let m = this.meters.get(e.conv);
      if (!m) this.meters.set(e.conv, (m = new Map()));
      const list = m.get(e.author) ?? [];
      list.push({ likes: Number(b.likes), dislikes: Number(b.dislikes), ts: e.ts });
      m.set(e.author, list);
    } else if (e.kind === 'poll-vote' && !e.local.deleted && !e.local.expired) {
      let m = this.pollVotes.get(String(b.target));
      if (!m) this.pollVotes.set(String(b.target), (m = new Map()));
      const cur = m.get(e.author);
      if (!cur || cur.ts <= e.ts) m.set(e.author, { choices: (b.choices as number[]).slice(), ts: e.ts });
    } else if (e.kind === 'pet' && !e.local.deleted) {
      const cur = this.pets.get(e.conv);
      if (!cur || cur.ts <= e.ts) this.pets.set(e.conv, { type: b.type as PetType, author: e.author, ts: e.ts, since: cur?.since ?? e.ts });
    } else if (e.kind === 'pet-act' && !e.local.deleted && !e.local.expired) {
      const list = this.petActs.get(e.conv) ?? [];
      if (!list.some((x) => x.id === e.id)) {
        list.push({ id: e.id, author: e.author, ts: e.ts, act: { ...b } as PetAct });
        list.sort((p, q) => p.ts - q.ts);
        this.petActs.set(e.conv, list.slice(-300));
      }
    } else if (e.kind === 'spotlight' && !e.local.deleted) {
      const cur = this.spotlights.get(e.conv);
      if (!cur || cur.ts <= e.ts) this.spotlights.set(e.conv, { target: (b.target as string | null) ?? '', until: Number(b.until), author: e.author, ts: e.ts });
    } else if (e.kind === 'mood' && !e.local.deleted) {
      let m = this.moods.get(e.conv);
      if (!m) this.moods.set(e.conv, (m = new Map()));
      const cur = m.get(e.author);
      if (!cur || cur.ts <= e.ts) m.set(e.author, { e: (b.e as string | null) ?? null, ts: e.ts });
    } else if (e.kind === 'delete' && !e.local.deleted) {
      this.revocations.set(String(b.target), { author: e.author, ts: e.ts });
      const target = this.byId.get(String(b.target));
      if (target) this.applyRevocation(target);
    } else if (this.revocations.has(e.id)) {
      this.applyRevocation(e);
    }
  }

  /** Honour "delete for everyone" only from the message's author, within the time window. */
  private applyRevocation(target: StoredEvent) {
    const rv = this.revocations.get(target.id);
    if (!rv || target.local.revoked || rv.author !== target.author || !isMessage(target)) return;
    // The site admin picks the limit (up to a day); a delete that arrives later than that is ignored.
    if (rv.ts - target.ts > MAX_DELETE_WINDOW_MS + DELETE_TOLERANCE_MS || rv.ts < target.ts) return;
    if (target.kind === 'image' || target.kind === 'file') void this.dropFile(String((target.body as Record<string, unknown>).fileId));
    target.body = {};
    target.local.revoked = true;
    this.queueWrite('events', target.id, target);
  }

  /** Highest contiguous sequence per author: "I have everything up to here". */
  private vector(conv: ConvId): Record<UserId, number> {
    const out: Record<UserId, number> = {};
    for (const [author, set] of this.seqs.get(conv) ?? []) {
      let n = 0;
      while (set.has(n + 1)) n++;
      out[author] = n;
    }
    return out;
  }

  private hasSeq(conv: ConvId, author: UserId, seq: number) {
    return this.seqs.get(conv)?.get(author)?.has(seq) ?? false;
  }

  // -------------------------------------------------------------- queries

  get me(): UserId {
    return this.identity?.userId ?? '';
  }

  eventsOf(conv: ConvId): StoredEvent[] {
    const c = this.convs.get(conv);
    const cut = Math.max(c?.clearedBefore ?? 0, this.historyStart);
    return (this.events.get(conv) ?? []).filter((e) => !e.local.deleted && !e.local.expired && e.ts > cut && e.kind !== 'react' && e.kind !== 'delete' && e.kind !== 'mood' && e.kind !== 'skip' && e.kind !== 'promise-reply' && e.kind !== 'meter' && e.kind !== 'edit' && e.kind !== 'spotlight' && e.kind !== 'pet' && e.kind !== 'pet-act' && e.kind !== 'poll-vote');
  }

  event(id: string | null | undefined): StoredEvent | undefined {
    return id ? this.byId.get(id) : undefined;
  }

  profileOf(userId: UserId): Profile | undefined {
    if (userId === this.me) return this.profile ?? undefined;
    return this.profiles.get(userId);
  }

  nameOf(userId: UserId): string {
    if (userId === this.me) return 'You';
    return this.profiles.get(userId)?.name ?? `User ${userId.slice(0, 4)}`;
  }

  peerStatus(userId: UserId): PeerStatus {
    const s = this.sessions.get(userId);
    if (s?.state === 'open') return 'connected';
    // Don't show "connecting…" forever when attempts keep failing.
    if (this.presence.get(userId) && (this.reconnect.get(userId)?.attempts ?? 0) >= UNREACHABLE_AFTER) return 'unreachable';
    if (s?.state === 'connecting') return 'connecting';
    return this.presence.get(userId) ? 'online' : 'offline';
  }

  routeOf(userId: UserId) {
    return this.sessions.get(userId)?.route ?? null;
  }

  group(conv: Conversation | undefined): GroupState | undefined {
    return conv?.groupId ? this.groups.get(conv.groupId) : undefined;
  }

  isMember(groupId: string, userId = this.me): boolean {
    return this.groups.get(groupId)?.members.has(userId) ?? false;
  }

  isAdmin(groupId: string, userId = this.me): boolean {
    return this.groups.get(groupId)?.members.get(userId)?.role === 'admin';
  }

  participants(conv: ConvId): UserId[] {
    if (conv.startsWith('dm:')) return conv.slice(3).split(':');
    const g = this.groups.get(conv.slice(2));
    return g ? [...g.members.keys()] : [];
  }

  /** The personal "(You)" chat: notes stored only on this device. */
  get selfConvId(): ConvId {
    return dmId(this.me, this.me);
  }

  isSelfChat(conv: ConvId | Conversation | undefined): boolean {
    const id = typeof conv === 'string' ? conv : conv?.id;
    return !!id && !!this.me && id === this.selfConvId;
  }

  /** Creates the personal chat once, pinned at the top like Teams. Nothing in it is ever sent. */
  private ensureSelfChat() {
    if (!this.me || this.convs.has(this.selfConvId)) return;
    this.saveConv({
      id: this.selfConvId,
      type: 'dm',
      peerId: this.me,
      pinned: true,
      muted: true,
      archived: false,
      unread: 0,
      lastTs: Date.now(),
      createdAt: Date.now(),
    });
  }

  convTitle(c: Conversation): string {
    if (this.isSelfChat(c)) return `${this.profile?.name ?? 'Me'} (You)`;
    if (c.type === 'dm') return this.nameOf(c.peerId!);
    const g = this.groups.get(c.groupId!);
    return g?.valid ? g.name : c.joining?.preview.name ?? 'Group';
  }

  convImage(c: Conversation): string | null {
    if (this.isSelfChat(c)) return this.profile?.avatar ?? null;
    if (c.type === 'dm') return this.profiles.get(c.peerId!)?.avatar ?? null;
    const g = this.groups.get(c.groupId!);
    return g?.valid ? g.image : c.joining?.preview.image ?? null;
  }

  lastEvent(conv: ConvId): StoredEvent | undefined {
    const list = this.eventsOf(conv);
    return list[list.length - 1];
  }

  describe(e: StoredEvent): string {
    if (e.local.revoked) return 'This message was deleted';
    // Never reveal a secret or view-once message in previews, replies, search or notifications.
    const fl = e.body as Record<string, unknown>;
    if (fl.viewOnce === true && e.kind !== 'op') {
      const what = e.kind === 'image' ? 'photo' : e.kind === 'gif' ? (fl.sticker ? 'sticker' : 'GIF') : e.kind === 'file' ? (fl.video === true ? 'video' : 'file') : e.kind === 'location' ? 'location' : 'message';
      return `View once ${what}`;
    }
    if (fl.secret === true && e.kind !== 'op') return 'Secret message';
    const b = e.body as Record<string, unknown>;
    switch (e.kind) {
      case 'text':
        return plainPreview(this.textOf(e));
      case 'image':
        return b.sticker === true ? 'Sticker' : b.caption ? `Photo: ${b.caption}` : 'Photo';
      case 'file':
        if (b.video === true) return b.caption ? `🎬 Video: ${b.caption}` : `🎬 Video${typeof b.duration === 'number' ? ` (${fmtSecs(b.duration)})` : ''}`;
        return b.voice === true ? `🎤 Voice message${typeof b.duration === 'number' ? ` (${fmtSecs(b.duration)})` : ''}` : sanitizeName(b.name);
      case 'location':
        return b.label ? `Location: ${b.label}` : 'Location';
      case 'gif':
        return b.sticker ? 'Sticker' : 'GIF';
      case 'hug':
        return '🤗 Virtual hug';
      case 'slap':
        return '🖐️ Virtual slap';
      case 'knock':
        return '🚪 Knock knock';
      case 'voice':
        return '📞 Voice call';
      case 'promise':
        return `🤞 Promise: ${String(b.text)}`;
      case 'poll':
        return `📊 Poll: ${String(b.q)}`;
      case 'op':
        return this.describeOp(e);
      default:
        return '';
    }
  }

  describeOp(e: StoredEvent): string {
    const b = e.body as Record<string, unknown>;
    const who = this.nameOf(e.author);
    const target = typeof b.userId === 'string' ? this.nameOf(b.userId) : '';
    switch (b.op) {
      case 'create':
        return `${who} created the group "${b.name}"`;
      case 'add':
        return `${who} added ${target}`;
      case 'join':
        return `${who} joined using an invite`;
      case 'remove':
        return `${who} removed ${target}`;
      case 'leave':
        return `${who} left`;
      case 'update':
        return b.name ? `${who} renamed the group to "${b.name}"` : b.image !== undefined ? `${who} changed the group picture` : `${who} updated the group description`;
      case 'role':
        return b.role === 'admin' ? `${who} made ${target} an admin` : `${who} removed ${target} as admin`;
      case 'tag':
        return typeof b.tag === 'string' && b.tag.trim() ? `${who} tagged ${target} as "${b.tag.trim().slice(0, 24)}"` : `${who} removed ${target}'s tag`;
      case 'revoke':
        return `${who} reset the invite link`;
      case 'delete':
        return `${who} deleted the group`;
      default:
        return 'Group updated';
    }
  }

  /** Delivery status of my own message for the ticks. */
  deliveryOf(e: StoredEvent): 'waiting' | 'sent' | 'delivered' | 'read' {
    // Notes to yourself are "read" the moment they're saved.
    if (this.isSelfChat(e.conv)) return 'read';
    const others = this.participants(e.conv).filter((u) => u !== this.me);
    const statuses = others.map((u) => e.local.receipts[u]);
    if (others.length && statuses.every((s) => s === 'read')) return 'read';
    if (others.length && statuses.every((s) => s)) return 'delivered';
    return e.local.sent || statuses.some(Boolean) ? 'sent' : 'waiting';
  }

  typingIn(conv: ConvId): UserId[] {
    const now = Date.now();
    return [...(this.typing.get(conv) ?? [])].filter(([, until]) => until > now).map(([u]) => u);
  }

  requests(): Contact[] {
    return [...this.contacts.values()].filter((c) => c.state === 'request');
  }

  // ------------------------------------------------------------ presence

  private relevantPeers(): Set<UserId> {
    const set = new Set<UserId>();
    for (const c of this.contacts.values()) if (c.state !== 'blocked') set.add(c.userId);
    for (const g of this.groups.values()) {
      if (!g.members.has(this.me) || g.deleted) continue;
      for (const m of g.members.keys()) set.add(m);
    }
    for (const members of this.restoredGroups.values()) for (const m of members) if (!this.isBlocked(m)) set.add(m);
    // Keep checking deleted accounts: if one comes back, it's back in its groups.
    for (const id of this.goneUsers) set.add(id);
    set.delete(this.me);
    return set;
  }

  private refreshWatch() {
    this.signaling?.watch([...this.relevantPeers()]);
  }

  private announceGroups() {
    const ids = [...this.groups.values()].filter((g) => g.members.has(this.me) && !g.deleted).map((g) => g.groupId);
    this.signaling?.announceGroups(ids);
  }

  private onPresence(userId: UserId, online: boolean) {
    const was = this.presence.get(userId);
    this.presence.set(userId, online);
    if (online !== was) {
      const t = this.connectTimers.get(userId);
      if (t) window.clearTimeout(t.timer);
      this.connectTimers.delete(userId);
    }
    if (online) {
      // A connection attempt made while they were away can't succeed: start fresh.
      const s = this.sessions.get(userId);
      if (!was && s?.state === 'connecting') s.close('restart');
      this.maybeConnect(userId);
    }
    else {
      const r = this.reconnect.get(userId);
      if (r?.timer) window.clearTimeout(r.timer);
      this.reconnect.delete(userId);
      // The server can't forward to someone who's offline.
      const s = this.sessions.get(userId);
      if (s?.viaServer) s.close('offline');
    }
    this.notify();
  }

  // --------------------------------------------------------- connections

  private isBlocked(userId: UserId) {
    return this.contacts.get(userId)?.state === 'blocked';
  }

  private knownKey(userId: UserId): PublicJwk | undefined {
    const c = this.contacts.get(userId);
    if (c?.pub) return c.pub;
    const d = this.directoryKeys.get(userId);
    if (d) return d;
    for (const g of this.groups.values()) {
      const m = g.members.get(userId) ?? g.former.get(userId);
      if (m) return m.pub;
    }
    return undefined;
  }

  /** Opens a connection to a peer if useful and possible. Lower ID offers; the other side asks it to. */
  maybeConnect(peer: UserId) {
    if (!this.identity || peer === this.me || this.isBlocked(peer)) return;
    if (!this.signaling?.online || !this.signaling.ice) return;
    if (this.presence.get(peer) === false) return;
    const existing = this.sessions.get(peer);
    if (existing?.state === 'open') return;
    // A direct connection to them failed recently: go straight to the server relay.
    if ((this.relayPreferred.get(peer) ?? 0) > Date.now()) return this.startRelay(peer);
    // Replace attempts that have been stuck for a while.
    if (existing?.state === 'connecting') {
      if (Date.now() - existing.createdAt < 10_000) return;
      existing.close('restart');
    }
    if (this.sessions.size >= MAX_SESSIONS) return;
    if (this.me < peer) {
      this.createSession(peer, true);
    } else {
      // The lower ID opens connections, so ask them to call us. If we asked very recently, or they
      // don't call back, try again shortly instead of giving up.
      const wait = 8000 - (Date.now() - (this.lastConnectAsk.get(peer) ?? 0));
      if (wait > 0) return this.scheduleConnect(peer, wait + 100);
      this.lastConnectAsk.set(peer, Date.now());
      void this.signaling.signal(peer, { kind: 'connect' });
      this.scheduleConnect(peer, 12_000);
    }
  }

  private connectTimers = new Map<UserId, { timer: number; tries: number }>();

  /** "Try again": forget earlier failures and connect now (directly first). */
  retryPeer(peer: UserId) {
    this.relayPreferred.delete(peer);
    const r = this.reconnect.get(peer);
    if (r?.timer) window.clearTimeout(r.timer);
    this.reconnect.delete(peer);
    const t = this.connectTimers.get(peer);
    if (t) window.clearTimeout(t.timer);
    this.connectTimers.delete(peer);
    this.lastConnectAsk.delete(peer);
    const s = this.sessions.get(peer);
    if (s && s.state !== 'open') s.close('restart');
    this.maybeConnect(peer);
    this.notify();
  }

  /** Retries a connection later while the peer is online and we still have no open channel. */
  private scheduleConnect(peer: UserId, delay: number) {
    const cur = this.connectTimers.get(peer);
    if (cur) window.clearTimeout(cur.timer);
    const tries = (cur?.tries ?? 0) + 1;
    if (tries > 15) return; // reset by the next presence change or opened connection
    const timer = window.setTimeout(() => {
      const s = this.sessions.get(peer);
      if (s?.state === 'open' || !this.presence.get(peer)) return;
      this.maybeConnect(peer);
    }, delay);
    this.connectTimers.set(peer, { timer, tries });
  }

  private createSession(peer: UserId, offerer: boolean): PeerSession {
    const sig = this.signaling!;
    const session: PeerSession = new PeerSession(
      this.identity!,
      peer,
      sig.ice!,
      offerer,
      {
        signal: (data) => void sig.signal(peer, data),
        onOpen: (s) => this.onSessionOpen(s),
        onMessage: (s, msg) => void this.onPeerMessage(s, msg),
        onClose: (s, reason) => this.onSessionClose(s, reason),
        onFileChannel: (s, ch) => this.onFileChannel(s, ch),
        onPeerKey: (_s, jwk) => this.learnKey(peer, jwk),
      },
      this.knownKey(peer),
    );
    this.sessions.set(peer, session);
    if (offerer) void session.start();
    this.notify();
    return session;
  }

  private learnKey(userId: UserId, jwk: PublicJwk) {
    const c = this.contacts.get(userId);
    if (c && !c.pub) this.saveContact({ ...c, pub: jwk });
  }

  private async onSignal(from: UserId, data: SignalData) {
    if (!this.identity || this.isBlocked(from) || !this.signaling?.ice) return;
    const existing = this.sessions.get(from);
    const relevant = this.relevantPeers().has(from);
    if (!relevant && !existing) {
      const strangers = [...this.sessions.keys()].filter((u) => !this.relevantPeers().has(u)).length;
      if (strangers >= MAX_STRANGER_SESSIONS) return;
    }
    if (data.kind === 'connect') {
      if (this.me < from && (!existing || existing.state === 'closed' || (existing.state === 'connecting' && Date.now() - existing.createdAt > 5000))) {
        existing?.close('restart');
        this.createSession(from, true);
      }
      return;
    }
    if (data.kind === 'offer') {
      if (this.me < from) return; // the lower ID always offers
      if (existing && existing.state !== 'closed') existing.close('replaced');
      const s = this.createSession(from, false);
      await s.handleSignal(data);
      return;
    }
    if (existing && existing.state !== 'closed') await existing.handleSignal(data);
  }

  private onSessionOpen(s: ChatSession) {
    this.reconnect.delete(s.peerId);
    const t = this.connectTimers.get(s.peerId);
    if (t) window.clearTimeout(t.timer);
    this.connectTimers.delete(s.peerId);
    // Over the server relay there's no signed handshake, so include the key (checked against the chat ID).
    s.send({ t: 'hello', v: 1, profile: this.profile, ...(s.viaServer ? { pub: this.identity?.publicJwk } : {}) });
    void this.flushOutbox(s);
    if (this.activeConv && this.participants(this.activeConv).includes(s.peerId)) this.sendHere(true);
    window.setTimeout(() => void s.detectRoute().then(() => this.notify()), 800);
    this.notify();
  }

  private onSessionClose(s: ChatSession, reason: string) {
    if (this.sessions.get(s.peerId) === s) this.sessions.delete(s.peerId);
    for (const req of this.fileRequests.values()) if (req.peer === s.peerId) req.abort.abort();
    this.notify();
    if (reason === 'replaced' || reason === 'restart' || this.isBlocked(s.peerId)) return;
    // A direct connection couldn't be made (strict NAT, no TURN): carry on through the server relay.
    if (!s.viaServer && (reason === 'timeout' || reason === 'failed' || reason === 'offer-failed') && this.presence.get(s.peerId) && this.signaling?.online) {
      this.relayPreferred.set(s.peerId, Date.now() + RELAY_RETRY_DIRECT_MS);
      return this.startRelay(s.peerId);
    }
    // Reconnect with backoff while the peer is still online and relevant.
    if (this.presence.get(s.peerId) && this.relevantPeers().has(s.peerId)) {
      const r = this.reconnect.get(s.peerId) ?? { attempts: 0 };
      r.attempts++;
      const delay = Math.min(60_000, 2000 * 2 ** Math.min(r.attempts, 5));
      if (r.timer) window.clearTimeout(r.timer);
      r.timer = window.setTimeout(() => this.maybeConnect(s.peerId), delay);
      this.reconnect.set(s.peerId, r);
    }
  }

  private newRelay(peer: UserId): RelaySession {
    const sig = this.signaling!;
    const relay = new RelaySession(peer, (frame) => sig.relay(peer, frame), {
      onMessage: (s, msg) => void this.onPeerMessage(s, msg),
      onClose: (s, reason) => this.onSessionClose(s, reason),
      onFileChannel: (s, ch) => this.onFileChannel(s, ch),
      onPeerKey: (_s, jwk) => this.learnKey(peer, jwk),
    });
    relay.peerKey = this.knownKey(peer) ?? null;
    const old = this.sessions.get(peer);
    if (old && old !== relay) old.close('restart');
    this.sessions.set(peer, relay);
    return relay;
  }

  /** Talk to a peer through the server because a direct connection isn't possible. */
  private startRelay(peer: UserId) {
    if (!this.identity || !this.signaling?.online || this.isBlocked(peer) || this.presence.get(peer) === false) return;
    if (this.sessions.get(peer)?.state === 'open') return;
    this.onSessionOpen(this.newRelay(peer));
  }

  /** A relayed frame arrived: the sender couldn't reach us directly either. */
  private onRelay(from: UserId, data: unknown) {
    if (!this.identity || from === this.me || this.isBlocked(from) || !this.signaling?.online) return;
    let s = this.sessions.get(from);
    if (!(s instanceof RelaySession) || s.state !== 'open') {
      if (!this.relevantPeers().has(from) && !s) {
        const strangers = [...this.sessions.keys()].filter((u) => !this.relevantPeers().has(u)).length;
        if (strangers >= MAX_STRANGER_SESSIONS) return;
      }
      this.relayPreferred.set(from, Date.now() + RELAY_RETRY_DIRECT_MS);
      s = this.newRelay(from);
      this.onSessionOpen(s);
    }
    (s as RelaySession).receive(data);
  }

  /**
   * Messages I wrote while we weren't connected go out right away, oldest
   * first. A message that's still unsent although a later one of mine already
   * went out would now arrive out of order and late: it's purged instead.
   */
  private async flushOutbox(s: ChatSession) {
    let purged = 0;
    for (const conv of this.sharedConvs(s.peerId)) {
      const mine = (this.events.get(conv) ?? []).filter((x) => x.author === this.me && !x.local.deleted && !x.local.expired).sort((a, b) => a.seq - b.seq);
      const delivered = (x: StoredEvent) => !!x.local.sent || Object.keys(x.local.receipts).length > 0;
      const lastSent = mine.reduce((n, x) => (delivered(x) ? Math.max(n, x.seq) : n), 0);
      for (const x of mine) {
        if (delivered(x)) continue;
        // Group operations always go out: membership depends on them.
        if (x.seq < lastSent && x.kind !== 'op') {
          await this.purgeUnsent(x);
          if (isMessage(x)) purged++;
        } else if (s.state === 'open' && s.send({ t: 'event', e: stripEvent(x) })) this.markSent(x);
      }
    }
    if (purged) this.toast(`${purged} unsent message${purged === 1 ? ' was' : 's were'} removed: newer messages had already been delivered.`);
    this.notify();
  }

  // ------------------------------------------------------------ expiry

  /** Messages and what belongs to them; emoji, like totals and group membership never expire. */
  private isTooOld(e: StoredEvent) {
    return this.expiryOn && !e.local.expired && e.kind !== 'op' && e.kind !== 'mood' && e.kind !== 'meter' && e.kind !== 'pet' && e.ts < Date.now() - MESSAGE_LIFETIME_MS;
  }

  /** Removes a message's content (and its photo or file) but keeps its number for gap-free sync. */
  private expire(e: StoredEvent) {
    if (e.local.expired) return;
    if ((e.kind === 'image' || e.kind === 'file') && typeof (e.body as Record<string, unknown>).fileId === 'string') void this.dropFile(String(e.body.fileId));
    e.local.expired = true;
    e.body = {};
    e.replyTo = null;
    this.queueWrite('events', e.id, e);
  }

  /** Previews for links in messages that came without one (fetched once per session, a couple at a time). */
  private previews = new Map<string, LinkPreview | null>();
  private previewQueue: string[] = [];
  private previewLoading = new Set<string>();

  /**
   * Preview for a link shown in a chat or in Links: the cached one, or null if
   * there's none. undefined while it's loading. Only with link previews on.
   */
  previewFor(url: string): LinkPreview | null | undefined {
    if (!this.settings.linkPreviews) return null;
    if (this.previews.has(url)) return this.previews.get(url)!;
    if (this.net === 'online' && !this.previewLoading.has(url) && !this.previewQueue.includes(url)) {
      this.previewQueue.push(url);
      queueMicrotask(() => this.pumpPreviews());
    }
    return undefined;
  }

  private pumpPreviews() {
    while (this.previewLoading.size < 2 && this.previewQueue.length) {
      const url = this.previewQueue.shift()!;
      if (this.previews.has(url)) continue;
      this.previewLoading.add(url);
      void this.linkPreview(url)
        .catch(() => null)
        .then((p) => {
          this.previews.set(url, p);
          if (this.previews.size > 500) this.previews.delete(this.previews.keys().next().value!);
        })
        .finally(() => {
          this.previewLoading.delete(url);
          this.notify();
          this.pumpPreviews();
        });
    }
  }

  /** Link preview for a URL I'm typing (only when I turned previews on). The picture is made small here. */
  async linkPreview(url: string): Promise<LinkPreview | null> {
    if (!this.settings.linkPreviews) return null;
    const raw = await this.signaling?.linkPreview(url);
    if (!raw || typeof raw.title !== 'string') return null;
    const p: LinkPreview = {
      url: String(raw.url ?? url).slice(0, 2000),
      title: raw.title.slice(0, 200),
      ...(typeof raw.description === 'string' && raw.description ? { description: raw.description.slice(0, 300) } : {}),
      ...(typeof raw.site === 'string' && raw.site ? { site: raw.site.slice(0, 80) } : {}),
    };
    if (typeof raw.image === 'string' && raw.image.startsWith('data:image/')) {
      const small = await shrinkImage(raw.image, 300).catch(() => null);
      if (small && small.length <= 60_000) p.image = small;
    }
    return validPreview(p) ? p : null;
  }

  /** Follows the admin's "auto-delete after 3 days" switch. */
  private async refreshSiteSettings() {
    try {
      const res = await fetch(`${SITE_BASE}/api/site`);
      if (!res.ok) return;
      const s = (await res.json()) as { messageExpiry?: boolean; deleteWindowSec?: number };
      if (typeof s.deleteWindowSec === 'number' && s.deleteWindowSec > 0) {
        this.deleteWindowMs = Math.min(MAX_DELETE_WINDOW_MS, s.deleteWindowSec * 1000);
        void db.put('kv', this.deleteWindowMs, 'deleteWindowMs');
      }
      const on = s.messageExpiry !== false;
      if (on === this.expiryOn) return;
      this.expiryOn = on;
      await db.put('kv', on, 'expiryOn');
      if (on) this.expireOld();
      this.notify();
    } catch {
      /* offline: keep the last known setting */
    }
  }

  /** Expires everything older than 3 days. Runs at start and every few minutes. */
  private expireOld() {
    let n = 0;
    for (const list of this.events.values()) {
      for (const e of list) {
        if (this.isTooOld(e)) {
          this.expire(e);
          n++;
        }
      }
    }
    if (n) this.notify();
  }

  /** Expired message numbers (mine as tombstones, plus ones others told me about) the requester doesn't have yet. */
  private expiredRanges(conv: ConvId, vector: Record<string, number>): Record<UserId, [number, number][]> {
    const seqs = new Map<UserId, number[]>();
    const add = (author: UserId, n: number) => {
      if (n <= (Number(vector?.[author]) || 0)) return;
      let l = seqs.get(author);
      if (!l) seqs.set(author, (l = []));
      l.push(n);
    };
    for (const e of this.events.get(conv) ?? []) if (e.local.expired) add(e.author, e.seq);
    for (const [author, ranges] of this.expiredSeqs.get(conv) ?? []) for (const [a, b] of ranges) for (let n = Math.max(a, (Number(vector?.[author]) || 0) + 1); n <= b; n++) add(author, n);
    const out: Record<UserId, [number, number][]> = {};
    for (const [author, list] of seqs) out[author] = toRanges(list);
    return out;
  }

  /** The other side says these message numbers expired: count them as received. */
  private markExpired(conv: ConvId, raw: unknown) {
    if (!raw || typeof raw !== 'object' || !CONV_RE.test(conv)) return;
    let authors = this.seqs.get(conv);
    if (!authors) this.seqs.set(conv, (authors = new Map()));
    let stored = this.expiredSeqs.get(conv);
    let budget = 100_000;
    let changed = false;
    for (const [author, ranges] of Object.entries(raw as Record<string, unknown>).slice(0, 64)) {
      if (!USER_ID_RE.test(author) || !Array.isArray(ranges)) continue;
      let set = authors.get(author);
      if (!set) authors.set(author, (set = new Set()));
      const fresh: number[] = [];
      for (const r of ranges.slice(0, 500)) {
        if (!Array.isArray(r) || !Number.isInteger(r[0]) || !Number.isInteger(r[1]) || r[0] < 1 || r[1] < r[0]) continue;
        for (let n = r[0]; n <= r[1] && budget > 0; n++, budget--) {
          if (!set.has(n)) {
            set.add(n);
            fresh.push(n);
          }
        }
      }
      if (fresh.length) {
        if (!stored) this.expiredSeqs.set(conv, (stored = new Map()));
        const merged = [...(stored.get(author) ?? []).flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i)), ...fresh];
        stored.set(author, toRanges(merged));
        changed = true;
      }
    }
    if (changed) {
      const obj: Record<string, Record<string, [number, number][]>> = {};
      for (const [c, m] of this.expiredSeqs) obj[c] = Object.fromEntries(m);
      void db.put('kv', obj, 'expiredSeqs');
    }
  }

  /**
   * Replaces a message nobody received with an empty signed "skip" event with
   * the same sequence number, so the other side's history stays gap-free.
   */
  private async purgeUnsent(x: StoredEvent) {
    const unsigned = { v: 1 as const, id: randomId(), conv: x.conv, author: this.me, seq: x.seq, ts: x.ts, kind: 'skip' as const, body: {}, replyTo: null };
    const skip: StoredEvent = { ...unsigned, sig: await sign(this.identity!, eventSignable(unsigned)), local: { receipts: {}, sent: false } };
    x.local.deleted = true;
    this.queueWrite('events', x.id, x);
    if (x.kind === 'image' || x.kind === 'file') this.byFile.delete((x.body as unknown as FileBody).fileId);
    this.store(skip);
  }

  private sendTo(peer: UserId, msg: Record<string, unknown>): boolean {
    const s = this.sessions.get(peer);
    return s?.state === 'open' ? s.send(msg) : false;
  }

  // -------------------------------------------------------- peer protocol

  private async onPeerMessage(s: ChatSession, msg: Record<string, unknown>) {
    const peer = s.peerId;
    if (this.isBlocked(peer)) return;
    switch (msg.t) {
      case 'hello':
        this.setProfile(peer, msg.profile);
        this.afterHello(s);
        break;
      case 'profile':
        this.setProfile(peer, msg.profile);
        break;
      case 'sync': {
        const conv = String(msg.conv);
        this.onSyncRequest(peer, conv, msg.vector as Record<string, number>);
        // Catch-up is mutual: if they're syncing a conversation we also have, ask them too.
        if (this.convs.has(conv) && !s.asked.has(conv)) this.requestSync(s, conv);
        // A member is syncing a group we don't know yet: we may have been added while
        // offline. Fetch it provisionally; it's dropped if the log doesn't include us.
        else if (!this.convs.has(conv) && /^g:[A-Za-z0-9_-]{16,40}$/.test(conv)) this.onGroupHello(peer, conv.slice(2));
        // Same for a direct chat we don't have yet (e.g. signed in on a new device).
        else if (!this.convs.has(conv) && conv === dmId(this.me, peer)) {
          this.ensureDm(peer, this.contacts.get(peer)?.state === 'contact' ? 'contact' : 'request');
          this.requestSync(s, conv);
          this.notify();
        }
        break;
      }
      case 'events':
        if (Array.isArray(msg.events)) {
          for (const e of msg.events.slice(0, SYNC_BATCH * 2)) await this.ingest(e, peer);
        }
        if (msg.expired && this.mayRead(peer, String(msg.conv))) this.markExpired(String(msg.conv), msg.expired);
        if (msg.done) this.onSyncDone(String(msg.conv));
        break;
      case 'event':
        await this.ingest(msg.e, peer);
        break;
      case 'receipt':
        if (Array.isArray(msg.items)) this.onReceipts(peer, msg.items as { id: string; status: ReceiptStatus }[]);
        break;
      case 'typing':
        this.onTyping(peer, String(msg.conv));
        break;
      case 'here':
        this.onHere(peer, String(msg.conv), msg.on === true);
        break;
      case 'group-hello':
        this.onGroupHello(peer, String(msg.groupId));
        break;
      case 'file-req':
        void this.serveFile(s, String(msg.fileId), String(msg.rid));
        break;
      case 'file-na':
        this.onFileUnavailable(String(msg.rid));
        break;
    }
  }

  private setProfile(peer: UserId, raw: unknown) {
    const p = sanitizeProfile(raw);
    if (!p) return;
    const cur = this.profiles.get(peer);
    if (cur && cur.updatedAt > p.updatedAt) return;
    this.profiles.set(peer, p);
    void db.put('kv', Object.fromEntries(this.profiles), 'profiles');
    this.notify();
  }

  /** Conversations both sides should keep in sync. */
  private sharedConvs(peer: UserId): ConvId[] {
    const out: ConvId[] = [];
    const dm = dmId(this.me, peer);
    if (this.convs.has(dm)) out.push(dm);
    for (const c of this.convs.values()) {
      if (c.type !== 'group' || !c.groupId) continue;
      const g = this.groups.get(c.groupId);
      const restored = this.restoredGroups.get(c.groupId);
      if (restored && !restored.includes(peer)) continue; // only its members can have the log
      if ((g?.members.has(peer) && g.members.has(this.me)) || c.joining || this.provisional.has(c.id)) out.push(c.id);
    }
    return out;
  }

  private requestSync(s: ChatSession, conv: ConvId) {
    s.asked.add(conv);
    s.send({ t: 'sync', conv, vector: this.vector(conv) });
  }

  private afterHello(s: ChatSession) {
    for (const conv of this.sharedConvs(s.peerId)) this.requestSync(s, conv);
    this.flushReceipts(s.peerId);
    this.resumeDownloads();
  }

  private mayRead(peer: UserId, conv: ConvId): boolean {
    if (this.isBlocked(peer)) return false;
    if (conv.startsWith('dm:')) return conv === dmId(this.me, peer) && this.convs.has(conv);
    const g = this.groups.get(conv.slice(2));
    return !!g && g.members.has(peer) && g.members.has(this.me);
  }

  private onSyncRequest(peer: UserId, conv: ConvId, vector: Record<string, number>) {
    if (!CONV_RE.test(conv)) return;
    if (!this.mayRead(peer, conv)) {
      this.sendTo(peer, { t: 'events', conv, events: [], done: true });
      return;
    }
    const want = (this.events.get(conv) ?? []).filter((e) => !e.local.deleted && !e.local.expired && !e.local.opened && !e.local.revoked && e.seq > (Number(vector?.[e.author]) || 0));
    // Numbers of messages that expired here: the other side marks them as done instead of asking forever.
    const expired = this.expiredRanges(conv, vector);
    // Group operations first so the receiver can verify the messages that follow.
    want.sort((a, b) => (a.kind === 'op' ? 0 : 1) - (b.kind === 'op' ? 0 : 1) || a.ts - b.ts);
    const strip = stripEvent;
    if (!want.length) {
      this.sendTo(peer, { t: 'events', conv, events: [], done: true, expired });
      return;
    }
    for (let i = 0; i < want.length; i += SYNC_BATCH) {
      const chunk = want.slice(i, i + SYNC_BATCH).map(strip);
      const done = i + SYNC_BATCH >= want.length;
      this.sendTo(peer, { t: 'events', conv, events: chunk, done, ...(done ? { expired } : {}) });
    }
    // They now have my messages: mark them as handed over.
    for (const e of want) if (e.author === this.me && !e.local.sent) this.markSent(e);
  }

  private onSyncDone(conv: ConvId) {
    if (this.provisional.has(conv)) {
      const c = this.convs.get(conv);
      // Someone said "you're in this group", but the log doesn't show it: drop it.
      if (c?.groupId && !this.isMember(c.groupId) && !c.joining) {
        this.convs.delete(conv);
        void db.delete('convs', conv);
        if (this.restoredGroups.delete(c.groupId)) this.saveRestoredGroups();
      }
      this.provisional.delete(conv);
      this.notify();
    }
  }

  private markSent(e: StoredEvent) {
    e.local.sent = true;
    this.queueWrite('events', e.id, e);
  }

  // -------------------------------------------------------------- ingest

  /**
   * Validates, verifies and stores an event from a peer (or myself).
   * Group events whose author we can't verify yet are held until the
   * operation that adds the author arrives.
   */
  private async ingest(raw: unknown, from?: UserId): Promise<'new' | 'dup' | 'held' | 'rejected'> {
    if (!validEvent(raw) || !this.identity) return 'rejected';
    const e = raw;
    if (this.byId.has(e.id) || this.hasSeq(e.conv, e.author, e.seq)) return 'dup';
    if (this.isBlocked(e.author)) return 'rejected';

    let key: PublicJwk | null | undefined = null;
    if (e.conv.startsWith('dm:')) {
      const [a, b] = e.conv.slice(3).split(':');
      if (a >= b || (a !== this.me && b !== this.me) || (e.author !== a && e.author !== b)) return 'rejected';
      if (e.kind === 'op') return 'rejected';
      // In a direct chat only the two participants exchange events.
      if (from && from !== a && from !== b) return 'rejected';
      key = e.author === this.me ? this.identity.publicJwk : this.knownKey(e.author) ?? this.sessions.get(e.author)?.peerKey;
      if (!key) return 'rejected';
    } else {
      const groupId = e.conv.slice(2);
      const conv = this.convs.get(e.conv);
      if (!conv) return 'rejected';
      const b = e.body as Record<string, unknown>;
      if (e.kind === 'op' && (b.op === 'create' || b.op === 'join')) {
        if (!(await keyMatchesId(b.pub, e.author))) return 'rejected';
        key = b.pub as PublicJwk;
      } else {
        const g = this.groups.get(groupId);
        key = g ? authorKey(g, e.author, e.ts) : null;
        if (!key) {
          const list = this.held.get(e.conv) ?? [];
          if (list.length < 500 && !list.some((x) => x.id === e.id)) list.push(e);
          this.held.set(e.conv, list);
          return 'held';
        }
      }
    }

    const { sig, ...unsigned } = e;
    if (!(await verify(key, eventSignable(unsigned), sig))) return 'rejected';
    if (this.byId.has(e.id) || this.hasSeq(e.conv, e.author, e.seq)) return 'dup';

    const stored: StoredEvent = { ...e, local: { receipts: {}, sent: e.author === this.me } };
    this.store(stored);

    if (e.kind === 'op') {
      await this.rederive(e.conv.slice(2));
      await this.retryHeld(e.conv);
    }
    if (e.author !== this.me) this.onNewIncoming(stored);
    this.notify();
    return 'new';
  }

  private store(e: StoredEvent) {
    this.index(e);
    if (this.isTooOld(e)) return void this.expire(e);
    this.queueWrite('events', e.id, e);
    let conv = this.convs.get(e.conv);
    if (!conv && e.conv.startsWith('dm:')) conv = this.ensureDm(e.author === this.me ? e.conv.slice(3).split(':').find((u) => u !== this.me)! : e.author, 'request');
    if (!conv) return;
    const next = { ...conv };
    // Messages from before this device's sign-in stay hidden: no time bump, no unread.
    const msg = isMessage(e) && e.ts > this.historyStart;
    if (msg && e.ts > next.lastTs) next.lastTs = e.ts;
    // A deleted chat comes back when a new message arrives.
    if (msg && next.hidden && e.ts > (next.clearedBefore ?? 0)) next.hidden = false;
    if (e.author !== this.me && msg && !(this.activeConv === e.conv && document.visibilityState === 'visible')) {
      next.unread += 1;
      if (this.mentionsMe(e)) next.mentioned = true;
      if (next.archived && !next.muted) next.archived = false;
    }
    this.saveConv(next);
  }

  private async retryHeld(conv: ConvId) {
    const list = this.held.get(conv);
    if (!list?.length) return;
    this.held.delete(conv);
    for (const e of list) await this.ingest(e);
  }

  private async rederive(groupId: string) {
    // Serialise derivations per group; they are async.
    const prev = this.groupLocks.get(groupId) ?? Promise.resolve();
    const run = prev.then(async () => {
      const ops = (this.events.get(`g:${groupId}`) ?? []).filter((e) => e.kind === 'op');
      const before = this.groups.get(groupId);
      const state = await deriveGroup(groupId, ops, this.goneUsers);
      this.groups.set(groupId, state);
      if (state.members.has(this.me) && this.restoredGroups.delete(groupId)) this.saveRestoredGroups();
      this.queueLinks();
      const conv = this.convs.get(`g:${groupId}`);
      if (conv?.joining && state.members.has(this.me)) {
        this.saveConv({ ...conv, joining: undefined });
        this.toast(`You joined ${state.name}`, 'success');
      }
      const membersChanged =
        !before || before.members.size !== state.members.size || [...state.members.keys()].some((m) => !before.members.has(m));
      if (membersChanged || before?.deleted !== state.deleted) {
        this.refreshWatch();
        this.announceGroups();
        for (const m of state.members.keys()) if (this.presence.get(m)) this.maybeConnect(m);
      }
      if (state.members.has(this.me) && state.members.get(this.me)?.role === 'admin') this.refreshInvitePreviews(groupId);
    });
    this.groupLocks.set(groupId, run.catch(() => {}));
    await run;
  }

  private incomingListeners = new Set<(e: StoredEvent) => void>();

  /** Called for each newly received message (not group operations). Used for notifications. */
  onIncoming(fn: (e: StoredEvent) => void) {
    this.incomingListeners.add(fn);
    return () => void this.incomingListeners.delete(fn);
  }

  /** Total unread messages in conversations that aren't muted (for the tab badge). */
  unreadTotal(): number {
    let n = 0;
    for (const c of this.convs.values()) if (!c.muted && c.unread > 0) n += c.unread;
    return n;
  }

  private onNewIncoming(e: StoredEvent) {
    if ((e.kind === 'pet' || e.kind === 'pet-act') && Date.now() - e.ts < PET_LIVE_MS) emitPet(e);
    if (!isMessage(e)) {
      if (e.kind === 'promise-reply' && e.author !== this.me && (e.body as Record<string, unknown>).answer === 'yes' && this.activeConv === e.conv && e.ts > this.historyStart) {
        emitBlast('🤝');
      }
      if (e.kind !== 'op') this.notify();
      return;
    }
    if (e.ts <= this.historyStart) return this.notify(); // old history synced to a new device: hidden
    for (const l of this.incomingListeners) l(e);
    const conv = this.convs.get(e.conv);
    const accepted = e.conv.startsWith('g:') || this.contacts.get(e.author)?.state === 'contact';
    const viewing = this.activeConv === e.conv && document.visibilityState === 'visible';
    const once = (e.body as Record<string, unknown>).viewOnce === true;
    this.queueReceipt(e, viewing && accepted && !once ? 'read' : 'delivered');
    this.typing.get(e.conv)?.delete(e.author);
    if ((e.kind === 'image' || e.kind === 'file') && accepted && conv) {
      const b = e.body as unknown as FileBody;
      if (b.size <= AUTO_DOWNLOAD_LIMIT) void this.download(b.fileId);
    }
  }

  // ----------------------------------------------------------- receipts

  private queueReceipt(e: StoredEvent, status: ReceiptStatus) {
    const mine = e.local.receipts[this.me];
    if (mine && rank[mine] >= rank[status]) return;
    e.local.receipts[this.me] = status;
    this.queueWrite('events', e.id, e);
    const list = (this.receiptQueue.get(e.author) ?? []).filter((r) => r.id !== e.id);
    list.push({ id: e.id, conv: e.conv, status });
    this.receiptQueue.set(e.author, list.slice(-2000));
    this.flushReceipts(e.author);
  }

  private flushReceipts(peer: UserId) {
    const list = this.receiptQueue.get(peer);
    if (list?.length && this.sendTo(peer, { t: 'receipt', items: list.slice(0, 500) })) {
      const rest = list.slice(500);
      if (rest.length) this.receiptQueue.set(peer, rest);
      else this.receiptQueue.delete(peer);
    } else if (list?.length) this.queueReceiptMail(peer);
    void db.put('kv', Object.fromEntries(this.receiptQueue), 'receipts');
  }

  private onReceipts(peer: UserId, items: { id: string; status: ReceiptStatus }[]) {
    let changed = false;
    for (const it of items.slice(0, 1000)) {
      const e = this.byId.get(String(it.id));
      if (!e || e.author !== this.me || (it.status !== 'delivered' && it.status !== 'read')) continue;
      if (!this.participants(e.conv).includes(peer)) continue;
      const cur = e.local.receipts[peer];
      if (cur && rank[cur] >= rank[it.status]) continue;
      e.local.receipts[peer] = it.status;
      e.local.sent = true;
      this.queueWrite('events', e.id, e);
      changed = true;
      // Everyone opened my view-once message: remove its content from my device too.
      if ((e.body as Record<string, unknown>).viewOnce === true && !e.local.opened && this.deliveryOf(e) === 'read') void this.consumeViewOnce(e.id);
    }
    if (changed) this.notify();
  }

  /**
   * Opens a view-once message: returns an in-memory copy for the viewer and
   * immediately deletes the stored content, so it can't be opened again (not
   * even after a reload while the viewer is open).
   */
  async takeViewOnce(id: string): Promise<ViewOnceSnapshot | null> {
    const e = this.byId.get(id);
    if (!e || e.author === this.me || (e.body as Record<string, unknown>).viewOnce !== true || e.local.opened) return null;
    const b = e.body as Record<string, unknown>;
    let url: string | undefined;
    if (e.kind === 'image' || e.kind === 'file') {
      const rec = await db.get<{ fileId: string; blob: Blob }>('files', String(b.fileId));
      if (!rec) return null; // not downloaded yet
      const type = e.kind === 'image' || (b.video === true && classify(String(b.name)) === 'video') ? mimeFor(String(b.name)) : 'application/octet-stream';
      url = URL.createObjectURL(rec.blob.slice(0, rec.blob.size, type));
    }
    const snapshot: ViewOnceSnapshot = { kind: e.kind, author: e.author, ts: e.ts, body: { ...b }, url };
    await this.consumeViewOnce(id);
    return snapshot;
  }

  /**
   * Called when a view-once message is closed after viewing (and on the sender
   * once everyone opened it): the content is deleted from this device and only
   * an "Opened" placeholder remains. Its sequence number stays, so sync never
   * brings it back.
   */
  async consumeViewOnce(id: string) {
    const e = this.byId.get(id);
    if (!e || (e.body as Record<string, unknown>).viewOnce !== true || e.local.opened) return;
    if (e.author !== this.me) this.queueReceipt(e, 'read');
    if (e.kind === 'image' || e.kind === 'file') await this.dropFile((e.body as unknown as FileBody).fileId);
    const b = e.body as Record<string, unknown>;
    e.body = { viewOnce: true, ...(b.sticker ? { sticker: true } : {}) };
    e.local.opened = true;
    this.queueWrite('events', e.id, e);
    void this.flushWrites();
    this.notify();
  }

  markRead(conv: ConvId) {
    const c = this.convs.get(conv);
    if (!c) return;
    // Nothing is read while the tab is in the background; it happens when the user comes back.
    if (document.visibilityState !== 'visible') return;
    if (c.unread || c.mentioned || c.markedUnread) this.saveConv({ ...c, unread: 0, mentioned: false, markedUnread: false });
    const accepted = conv.startsWith('g:') || this.contacts.get(c.peerId!)?.state === 'contact';
    if (!accepted || document.visibilityState !== 'visible') return this.notify();
    for (const e of this.events.get(conv) ?? []) {
      if (e.author !== this.me && isMessage(e) && e.local.receipts[this.me] !== 'read' && (e.body as Record<string, unknown>).viewOnce !== true)
        this.queueReceipt(e, 'read');
    }
    this.notify();
  }

  setActive(conv: ConvId | null) {
    const prev = this.activeConv;
    this.activeConv = conv;
    if (prev && prev !== conv) {
      this.sendHere(false, prev, false);
      // Leaving a locked chat locks it again.
      this.unlocked.delete(prev);
    }
    this.sendHere();
    if (conv) {
      this.markRead(conv);
      for (const p of this.participants(conv)) if (p !== this.me) this.maybeConnect(p);
    }
  }

  // -------------------------------------------------------------- typing

  sendTyping(conv: ConvId) {
    const last = this.typingSent.get(conv) ?? 0;
    if (Date.now() - last < 2500) return;
    this.typingSent.set(conv, Date.now());
    for (const p of this.participants(conv)) if (p !== this.me) this.sendTo(p, { t: 'typing', conv });
  }

  private onTyping(peer: UserId, conv: ConvId) {
    if (!this.participants(conv).includes(peer)) return;
    let m = this.typing.get(conv);
    if (!m) this.typing.set(conv, (m = new Map()));
    m.set(peer, Date.now() + TYPING_TTL);
    this.notify();
    window.setTimeout(() => this.notify(), TYPING_TTL + 50);
  }

  // ------------------------------------------------------------- sending

  private nextSeq(conv: ConvId): number {
    const n = (this.mySeq.get(conv) ?? 0) + 1;
    this.mySeq.set(conv, n);
    void db.put('kv', Object.fromEntries(this.mySeq), 'seqs');
    return n;
  }

  private async makeEvent(conv: ConvId, kind: EventKind, body: Record<string, unknown>, replyTo: string | null = null): Promise<ChatEvent> {
    if (this.fwdTag !== null && FORWARDABLE.has(kind)) body = { ...body, fwd: this.fwdTag };
    const unsigned = { v: 1 as const, id: randomId(), conv, author: this.me, seq: this.nextSeq(conv), ts: Date.now(), kind, body, replyTo };
    return { ...unsigned, sig: await sign(this.identity!, eventSignable(unsigned)) };
  }

  /** Stores my event and pushes it to every connected participant. */
  private async publish(e: ChatEvent) {
    const stored: StoredEvent = { ...e, local: { receipts: {}, sent: false } };
    this.store(stored);
    if (e.kind === 'op') await this.rederive(e.conv.slice(2));
    let pushed = false;
    for (const p of this.participants(e.conv)) {
      if (p === this.me) continue;
      if (this.sendTo(p, { t: 'event', e })) pushed = true;
      else {
        this.maybeConnect(p);
        this.queueMail(p, e.id);
      }
      // The server pushes only if their app isn't connected (it knows at once when an app closes;
      // a peer connection can still look open here for a few seconds).
      if (isMessage(e)) this.pushFor(p, e.conv, this.mentionsPeer(e, p));
    }
    if (pushed) this.markSent(stored);
    this.notify();
    return stored;
  }

  private canPost(conv: ConvId): string | null {
    const c = this.convs.get(conv);
    if (!c) return 'Conversation not found.';
    if (c.type === 'dm') {
      if (this.isBlocked(c.peerId!)) return 'Unblock this contact to send messages.';
      return null;
    }
    const g = this.groups.get(c.groupId!);
    if (c.joining) return 'You can send messages once you have been added to the group.';
    if (!g?.members.has(this.me)) return "You're no longer a member of this group.";
    if (g.deleted) return 'This group was deleted.';
    return null;
  }

  async sendText(conv: ConvId, text: string, replyTo: string | null = null, mode: SendMode = 'normal', mention?: { users: UserId[]; everyone: boolean }, preview?: LinkPreview | null) {
    const t = text.trim();
    if (!t) return;
    this.typingSent.delete(conv);
    const err = this.canPost(conv) ?? this.promiseLockText(conv);
    if (err) return this.toast(err, 'error');
    // @mentions only in groups, and only of people who are in it.
    const g = conv.startsWith('g:') ? this.groups.get(conv.slice(2)) : undefined;
    const users = g && mention ? [...new Set(mention.users)].filter((u) => u !== this.me && g.members.has(u)).slice(0, 64) : [];
    const extra: Record<string, unknown> = {};
    if (users.length) extra.mentions = users;
    if (g && mention?.everyone) extra.everyone = true;
    // A link preview goes only with a normal message, and only if the link is still in the text.
    if (preview && mode === 'normal' && t.length <= MAX_TEXT && t.includes(preview.url.replace(/\/$/, '')) && validPreview(preview)) extra.preview = preview;
    for (let i = 0; i < t.length; i += MAX_TEXT) {
      await this.publish(await this.makeEvent(conv, 'text', withMode({ text: t.slice(i, i + MAX_TEXT), ...(i === 0 ? extra : {}) }, mode), i === 0 ? replyTo : null));
    }
    this.acceptIfRequest(conv);
  }

  async sendGif(conv: ConvId, gif: { id: string; url: string; width: number; height: number; title?: string }, sticker: boolean, replyTo: string | null = null, mode: SendMode = 'normal') {
    const err = this.canPost(conv) ?? this.promiseLockText(conv);
    if (err) return this.toast(err, 'error');
    const body: Record<string, unknown> = { id: gif.id, url: gif.url, width: Math.round(gif.width), height: Math.round(gif.height) };
    if (gif.title) body.title = gif.title.slice(0, 120);
    if (sticker) {
      body.sticker = true;
      this.noteStickerUsed(gifStickerKey(gif));
    }
    withMode(body, mode);
    await this.publish(await this.makeEvent(conv, 'gif', body, replyTo));
    this.acceptIfRequest(conv);
  }

  async sendLocation(conv: ConvId, loc: LocationBody, replyTo: string | null = null, mode: SendMode = 'normal') {
    const err = this.canPost(conv) ?? this.promiseLockText(conv);
    if (err) return this.toast(err, 'error');
    const body: Record<string, unknown> = { lat: +loc.lat.toFixed(6), lng: +loc.lng.toFixed(6) };
    if (loc.accuracy !== undefined) body.accuracy = Math.round(loc.accuracy);
    if (loc.label) body.label = loc.label.slice(0, 200);
    if (loc.current) body.current = true;
    withMode(body, mode);
    await this.publish(await this.makeEvent(conv, 'location', body, replyTo));
  }

  async sendFiles(conv: ConvId, files: File[], as: FileClass, caption = '', replyTo: string | null = null, mode: SendMode = 'normal') {
    const err = this.canPost(conv) ?? this.promiseLockText(conv);
    if (err) return this.toast(err, 'error');
    for (const [i, file] of files.entries()) {
      const problem = validateOutgoing(file, as);
      if (problem) {
        this.toast(problem, 'error');
        continue;
      }
      try {
        const cls = classify(file.name)!;
        if (cls === 'image' && !(await isRealImage(file))) {
          this.toast(`${file.name} isn't a valid image.`, 'error');
          continue;
        }
        if (cls === 'video' && !(await isRealVideo(file))) {
          this.toast(`${file.name} isn't a video this app can send.`, 'error');
          continue;
        }
        const fileId = randomId();
        const sha256 = await sha256Hex(await file.arrayBuffer());
        const body: Record<string, unknown> = {
          fileId,
          name: sanitizeName(file.name),
          size: file.size,
          type: mimeFor(file.name),
          sha256,
        };
        if (cls === 'image') Object.assign(body, await imageInfo(file).catch(() => ({})));
        if (cls === 'video') Object.assign(body, { video: true }, await videoInfo(file).catch(() => ({})));
        if (caption && i === 0) body.caption = caption.slice(0, 1000);
        withMode(body, mode);
        const blob = new Blob([file], { type: mimeFor(file.name) });
        await db.put('files', { fileId, blob });
        this.haveFiles.add(fileId);
        this.transfers.set(fileId, { status: 'done' });
        await this.publish(await this.makeEvent(conv, cls === 'image' ? 'image' : 'file', body, i === 0 ? replyTo : null));
      } catch {
        this.toast(`Couldn't prepare ${file.name}.`, 'error');
      }
    }
  }

  // ----------------------------------------------------- small helpers

  /** "Mark as unread": the chat stays bold until opened. */
  markUnread(conv: ConvId) {
    const c = this.convs.get(conv);
    if (!c) return;
    if (this.activeConv === conv) this.activeConv = null;
    this.saveConv({ ...c, markedUnread: true });
    this.notify();
  }

  /** Stop (or start again) notifications from one person in a group. */
  toggleMuteMember(conv: ConvId, userId: UserId) {
    const c = this.convs.get(conv);
    if (!c) return;
    const list = c.mutedMembers ?? [];
    this.saveConv({ ...c, mutedMembers: list.includes(userId) ? list.filter((u) => u !== userId) : [...list, userId] });
    this.notify();
  }

  isMemberMuted(conv: ConvId, userId: UserId) {
    return !!this.convs.get(conv)?.mutedMembers?.includes(userId);
  }

  /** Every version of an edited message, oldest first (the original included). */
  editHistoryOf(e: StoredEvent): { text: string; ts: number }[] {
    const original = String((e.body as Record<string, unknown>).text ?? '');
    return [{ text: original, ts: e.ts }, ...(this.editHistory.get(e.id) ?? []).filter((h) => h.author === e.author).map((h) => ({ text: h.text, ts: h.ts }))];
  }

  /** My 5 quick reactions (id for the built-in ones, else the emoji itself). */
  quickReactions(): { id: Reaction; emoji: string; label: string }[] {
    const list = this.settings.quickReactions?.length === 5 ? this.settings.quickReactions : REACTIONS.map((r) => r.emoji);
    return list.map((em) => {
      const q = REACTIONS.find((r) => r.emoji === em);
      return q ? { id: q.id, emoji: q.emoji, label: q.label } : { id: em, emoji: em, label: em };
    });
  }

  isSupporter(userId: UserId) {
    return this.supporters.has(userId);
  }

  /** The "thank you, supporter" card is waiting to be seen (once, when I become one). */
  supporterThanks = false;

  /** The directory (or the admin, live) says who's a ☕ supporter. */
  setSupporter(userId: UserId, on: boolean, quiet = false) {
    const was = this.supporters.has(userId);
    if (on) {
      this.supporters.add(userId);
      goldSeeds.add(userId);
    } else {
      this.supporters.delete(userId);
      goldSeeds.delete(userId);
    }
    if (userId === this.me && on) {
      void db.get<boolean>('kv', 'supporterThanked').then((seen) => {
        if (!seen && this.supporters.has(this.me)) {
          this.supporterThanks = true;
          this.notify();
        }
      });
    }
    if (userId === this.me && !on) void db.delete('kv', 'supporterThanked');
    if (was !== on && !quiet) this.notify();
  }

  dismissSupporterThanks() {
    this.supporterThanks = false;
    void db.put('kv', true, 'supporterThanked');
    this.notify();
  }

  // ------------------------------------------------ connection doctor

  /** What the connection check needs to know. */
  diagnostics() {
    return {
      net: this.net,
      ice: this.signaling?.ice ?? null,
      mailbox: mailboxSupported && !!this.box && this.profile?.boxKey === this.box.pub,
      pushWanted: this.settings.desktopNotifications,
    };
  }

  /** Can I reach my mailbox right now? */
  async mailboxReachable(): Promise<boolean> {
    if (!this.signaling) return false;
    try {
      await this.signaling.mailFetch();
      return true;
    } catch {
      return false;
    }
  }

  // -------------------------------------------------- verify a contact

  /**
   * A 60-digit safety code from both people's chat IDs and mailbox keys (the
   * same on both phones). Compare it in person; if it matches, mark verified.
   */
  async safetyCode(peer: UserId): Promise<string | null> {
    if (!this.identity) return null;
    const mine = `${this.me}:${this.profile?.boxKey ?? ''}`;
    const theirs = `${peer}:${this.profiles.get(peer)?.boxKey ?? ''}`;
    const key = [mine, theirs].sort().join('|');
    const cached = this.safetyCodes.get(key);
    if (cached) return cached;
    const hash = await sha256(new TextEncoder().encode(`humble-safety-v1|${key}`));
    let digits = '';
    for (let i = 0; i < 30; i++) digits += String(((hash[i] << 8) | hash[(i + 1) % hash.length]) % 100).padStart(2, '0');
    this.safetyCodes.set(key, digits);
    return digits;
  }

  /** none: never verified · verified: still matches · changed: their keys changed since. */
  async verifyState(peer: UserId): Promise<'none' | 'verified' | 'changed'> {
    const saved = this.verified.get(peer);
    if (!saved) return 'none';
    return saved === (await this.safetyCode(peer)) ? 'verified' : 'changed';
  }

  async setVerified(peer: UserId, on: boolean) {
    if (on) {
      const code = await this.safetyCode(peer);
      if (code) this.verified.set(peer, code);
    } else this.verified.delete(peer);
    await db.put('kv', Object.fromEntries(this.verified), 'verified');
    this.notify();
  }

  // ------------------------------------------------ official Humble chat

  async fetchNews() {
    try {
      const res = await fetch(`${SITE_BASE}/api/news`, { cache: 'no-store' });
      if (!res.ok) return;
      const j = (await res.json()) as { posts?: NewsPost[] };
      if (Array.isArray(j.posts)) {
        this.news = j.posts.filter((p) => typeof p?.id === 'string' && typeof p.text === 'string').slice(-50);
        this.notify();
      }
    } catch {
      /* offline */
    }
  }

  newsUnread(): number {
    return this.news.filter((p) => p.at > this.newsSeenAt).length;
  }

  markNewsSeen() {
    const last = this.news[this.news.length - 1]?.at ?? 0;
    if (last <= this.newsSeenAt) return;
    this.newsSeenAt = last;
    void db.put('kv', last, 'newsSeenAt');
    this.notify();
  }

  async reactNews(id: string, emoji: string) {
    const post = this.news.find((p) => p.id === id);
    const mine = post && Object.entries(post.reactions).find(([, who]) => who.includes(this.me))?.[0];
    const ok = await this.signaling?.newsReact(id, mine === emoji ? null : emoji);
    if (!ok) return this.toast("Couldn't react. Try again when you're online.", 'error');
    await this.fetchNews();
  }

  // ---------------------------------------------------------- send later

  scheduledIn(conv: ConvId) {
    return this.scheduled.filter((m) => m.conv === conv).sort((a, b) => a.at - b.at);
  }

  async scheduleText(conv: ConvId, text: string, at: number, replyTo: string | null = null, mention?: { users: UserId[]; everyone: boolean }) {
    const t = text.trim();
    if (!t) return;
    if (at <= Date.now() + 30_000) return this.toast('Pick a time at least a minute from now.', 'error');
    this.scheduled.push({ id: randomId(), conv, text: t, at, replyTo, mention });
    await db.put('kv', this.scheduled, 'scheduled');
    this.notify();
  }

  async cancelScheduled(id: string) {
    this.scheduled = this.scheduled.filter((m) => m.id !== id);
    await db.put('kv', this.scheduled, 'scheduled');
    this.notify();
  }

  async sendScheduledNow(id: string) {
    const m = this.scheduled.find((x) => x.id === id);
    if (!m) return;
    await this.cancelScheduled(id);
    await this.sendText(m.conv, m.text, m.replyTo, 'normal', m.mention);
  }

  private sendingDue = false;
  private async sendDue() {
    if (this.sendingDue || !this.identity || !this.scheduled.length) return;
    this.sendingDue = true;
    try {
      const now = Date.now();
      for (const m of [...this.scheduled].sort((a, b) => a.at - b.at)) {
        if (m.at > now) break;
        if (!this.convs.has(m.conv) || this.canPost(m.conv)) {
          // The chat is gone or can't take messages: drop it and say so.
          await this.cancelScheduled(m.id);
          this.toast("A scheduled message couldn't be sent: that chat can't take messages any more.", 'error');
          continue;
        }
        await this.sendScheduledNow(m.id);
      }
    } finally {
      this.sendingDue = false;
    }
  }

  // -------------------------------------------------------------- drafts

  /** Saves everything waiting to be written (messages, drafts) right now, e.g. before a refresh. */
  async saveNow() {
    window.clearTimeout(this.draftTimer);
    await db.put('kv', Object.fromEntries(this.drafts), 'drafts').catch(() => {});
    await this.flushWrites();
  }

  draftOf(conv: ConvId): string {
    return this.drafts.get(conv) ?? '';
  }

  /** Keeps what's typed per chat; the chat list shows "Draft:" for it. Saved shortly after typing stops. */
  setDraft(conv: ConvId, text: string) {
    const had = !!this.drafts.get(conv)?.trim();
    if (text) this.drafts.set(conv, text);
    else this.drafts.delete(conv);
    window.clearTimeout(this.draftTimer);
    this.draftTimer = window.setTimeout(() => void db.put('kv', Object.fromEntries(this.drafts), 'drafts'), 800);
    if (had !== !!text.trim()) this.notify();
  }

  // ------------------------------------------------------------- starred

  isStarred(id: string) {
    return this.starred.some((s) => s.id === id);
  }

  /** Stars a message: keeps a copy of it (and of its photo, voice message or file) on this device. */
  async star(e: StoredEvent) {
    if (this.isStarred(e.id) || e.local.revoked || !isMessage(e)) return;
    const b = e.body as Record<string, unknown>;
    if (b.viewOnce === true || b.secret === true) return this.toast("Secret and view-once messages can't be starred.");
    const item: StarredItem = { id: e.id, conv: e.conv, author: e.author, ts: e.ts, kind: e.kind, starredAt: Date.now() };
    if (e.kind === 'text') item.text = this.textOf(e);
    else if (e.kind === 'image' || e.kind === 'file') {
      Object.assign(item, { fileId: String(b.fileId), name: sanitizeName(b.name), caption: b.caption ? String(b.caption) : undefined, voice: b.voice === true, duration: typeof b.duration === 'number' ? b.duration : undefined, sticker: b.sticker === true });
      const rec = await db.get<{ fileId: string; blob: Blob }>('files', String(b.fileId));
      if (rec) await db.put('files', { fileId: `star:${b.fileId}`, blob: rec.blob });
      else item.missingFile = true;
    } else if (e.kind === 'gif') item.gif = { url: String(b.url), width: Number(b.width), height: Number(b.height), sticker: b.sticker === true };
    else if (e.kind === 'location') item.location = { lat: Number(b.lat), lng: Number(b.lng), label: b.label ? String(b.label) : undefined };
    else item.text = this.describe(e);
    this.starred = [item, ...this.starred];
    await db.put('kv', this.starred, 'starred');
    this.toast('Starred', 'success');
    this.notify();
  }

  async unstar(id: string) {
    const item = this.starred.find((s) => s.id === id);
    if (!item) return;
    this.starred = this.starred.filter((s) => s.id !== id);
    if (item.fileId) await db.delete('files', `star:${item.fileId}`).catch(() => {});
    await db.put('kv', this.starred, 'starred');
    this.notify();
  }

  /** The starred copy of a photo, voice message or file (an object URL; revoke when done). */
  async starredFileUrl(item: StarredItem): Promise<string | null> {
    if (!item.fileId) return null;
    const rec = await db.get<{ fileId: string; blob: Blob }>('files', `star:${item.fileId}`);
    if (!rec) return null;
    const inline = item.kind === 'image' || item.voice;
    return URL.createObjectURL(rec.blob.slice(0, rec.blob.size, inline ? mimeFor(item.name ?? '') : 'application/octet-stream'));
  }

  /** Is the original still in the chat (not expired, deleted or cleared)? */
  canJumpTo(item: StarredItem) {
    const e = this.byId.get(item.id);
    return !!e && !e.local.deleted && !e.local.expired && !e.local.revoked && this.eventsOf(item.conv).some((x) => x.id === item.id);
  }

  // ---------------------------------------------------------- my stickers

  async saveMySticker(dataUrl: string) {
    await this.saveMyStickers([dataUrl]);
  }

  /** Adds several stickers at once (bulk add). Returns how many were added. */
  async saveMyStickers(urls: string[]): Promise<number> {
    const ok = urls.filter((u) => u.startsWith('data:image/') || u.startsWith('gif:'));
    if (!ok.length) return 0;
    const had = new Set(this.myStickers);
    const fresh = new Set(ok.filter((u) => !had.has(u))).size;
    this.myStickers = [...new Set([...ok, ...this.myStickers])].slice(0, MAX_MY_STICKERS);
    await db.put('kv', this.myStickers, 'myStickers');
    this.notify();
    return fresh;
  }

  isStickerFav(key: string) {
    return this.stickerFavs.includes(key);
  }

  /** ⭐ Adds a sticker to favourites, or takes it off. */
  async toggleStickerFav(key: string) {
    if (!key.startsWith('data:image/') && !key.startsWith('gif:')) return;
    const on = !this.stickerFavs.includes(key);
    this.stickerFavs = on ? [key, ...this.stickerFavs].slice(0, MAX_STICKER_FAVS) : this.stickerFavs.filter((s) => s !== key);
    await db.put('kv', this.stickerFavs, 'stickerFavs');
    this.toast(on ? 'Added to favourite stickers' : 'Removed from favourites', 'success');
    this.notify();
  }

  /** Remembers a sticker I just sent (for "Recent"). */
  private noteStickerUsed(key: string) {
    this.stickerRecent = [key, ...this.stickerRecent.filter((s) => s !== key)].slice(0, MAX_STICKER_RECENT);
    void db.put('kv', this.stickerRecent, 'stickerRecent');
  }

  clearRecentStickers() {
    this.stickerRecent = [];
    void db.put('kv', this.stickerRecent, 'stickerRecent');
    this.notify();
  }

  async removeMySticker(dataUrl: string) {
    this.myStickers = this.myStickers.filter((s) => s !== dataUrl);
    await db.put('kv', this.myStickers, 'myStickers');
    this.notify();
  }

  /** Saves a sticker someone sent me to My stickers (photo stickers and GIF stickers). */
  async saveStickerFrom(e: StoredEvent) {
    const b = e.body as Record<string, unknown>;
    if (b.sticker !== true) return;
    if (e.kind === 'gif') {
      await this.saveMySticker(gifStickerKey({ id: String(b.id), url: String(b.url), width: Number(b.width), height: Number(b.height) }));
      return this.toast('Saved to My stickers', 'success');
    }
    const rec = await db.get<{ fileId: string; blob: Blob }>('files', String(b.fileId));
    if (!rec) return this.toast("That sticker isn't on this device yet.", 'error');
    const url = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(rec.blob.slice(0, rec.blob.size, mimeFor(String(b.name))));
    });
    await this.saveMySticker(url);
    this.toast('Saved to My stickers', 'success');
  }

  /** Sends one of my stickers: a small image shown without a bubble (or a saved GIF sticker). */
  async sendMySticker(conv: ConvId, dataUrl: string, replyTo: string | null = null) {
    const err = this.canPost(conv) ?? this.promiseLockText(conv);
    if (err) return this.toast(err, 'error');
    this.noteStickerUsed(dataUrl);
    if (dataUrl.startsWith('gif:')) {
      try {
        const g = JSON.parse(dataUrl.slice(4)) as { id: string; url: string; width: number; height: number };
        return void (await this.sendGif(conv, g, true, replyTo));
      } catch {
        return this.toast("Couldn't send the sticker.", 'error');
      }
    }
    try {
      // Decoded by hand: the page's security policy doesn't allow fetching data: URLs.
      const [head, b64] = dataUrl.split(',');
      const type = /^data:([^;]+)/.exec(head)?.[1] ?? 'image/png';
      const blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type });
      const ext = blob.type === 'image/webp' ? 'webp' : 'png';
      const name = `sticker.${ext}`;
      const fileId = randomId();
      const sha256 = await sha256Hex(await blob.arrayBuffer());
      const stored = new Blob([blob], { type: mimeFor(name) });
      await db.put('files', { fileId, blob: stored });
      this.haveFiles.add(fileId);
      this.transfers.set(fileId, { status: 'done' });
      const body = { fileId, name, size: blob.size, type: mimeFor(name), sha256, width: 256, height: 256, sticker: true };
      await this.publish(await this.makeEvent(conv, 'image', body, replyTo));
      this.acceptIfRequest(conv);
    } catch {
      this.toast("Couldn't send the sticker.", 'error');
    }
  }

  /** Sends a recorded voice message (an audio file marked as voice). */
  async sendVoice(conv: ConvId, blob: Blob, ext: 'webm' | 'm4a' | 'ogg', seconds: number, replyTo: string | null = null) {
    const err = this.canPost(conv) ?? this.promiseLockText(conv);
    if (err) return this.toast(err, 'error');
    if (!blob.size || blob.size > MAX_FILE_SIZE) return this.toast("That recording couldn't be sent.", 'error');
    try {
      const fileId = randomId();
      const name = `Voice message.${ext}`;
      const sha256 = await sha256Hex(await blob.arrayBuffer());
      const stored = new Blob([blob], { type: mimeFor(name) });
      await db.put('files', { fileId, blob: stored });
      this.haveFiles.add(fileId);
      this.transfers.set(fileId, { status: 'done' });
      const body = { fileId, name, size: blob.size, type: mimeFor(name), sha256, voice: true, duration: Math.round(seconds * 10) / 10 };
      await this.publish(await this.makeEvent(conv, 'file', body, replyTo));
      this.acceptIfRequest(conv);
    } catch {
      this.toast("Couldn't send the voice message.", 'error');
    }
  }

  // --------------------------------------------------------------- files

  hasFile(fileId: string) {
    return this.haveFiles.has(fileId);
  }

  transferOf(fileId: string): FileTransferState {
    if (this.haveFiles.has(fileId)) return { status: 'done' };
    return this.transfers.get(fileId) ?? { status: 'missing' };
  }

  async fileUrl(fileId: string): Promise<string | null> {
    const cached = this.fileUrls.get(fileId);
    if (cached) return cached;
    const rec = await db.get<{ fileId: string; blob: Blob }>('files', fileId);
    if (!rec) return null;
    const e = this.byFile.get(fileId);
    const type = e ? mimeFor(String((e.body as Record<string, unknown>).name)) : 'application/octet-stream';
    // Images display inline; everything else is handed to the browser as an opaque download.
    // Voice messages keep their audio type so every browser can play them.
    const fb = e?.body as Record<string, unknown> | undefined;
    const inline = e?.kind === 'image' || fb?.voice === true || (fb?.video === true && classify(String(fb.name)) === 'video');
    const blob = inline ? rec.blob.slice(0, rec.blob.size, type) : rec.blob.slice(0, rec.blob.size, 'application/octet-stream');
    const url = URL.createObjectURL(blob);
    this.fileUrls.set(fileId, url);
    return url;
  }

  /** Fetches a file from whoever has it: the author first, then other participants. */
  async download(fileId: string) {
    if (this.haveFiles.has(fileId)) return;
    const e = this.byFile.get(fileId);
    if (!e) return;
    const cur = this.transfers.get(fileId);
    if (cur?.status === 'downloading') return;
    const req: FileRequest = { rid: '', fileId, conv: e.conv, peer: '', tried: new Set(), abort: new AbortController() };
    this.requestFrom(req);
  }

  private requestFrom(req: FileRequest) {
    const e = this.byFile.get(req.fileId);
    if (!e) return;
    const candidates = [e.author, ...this.participants(e.conv)].filter(
      (p, i, a) => p !== this.me && a.indexOf(p) === i && !req.tried.has(p) && this.sessions.get(p)?.state === 'open',
    );
    const peer = candidates[0];
    if (!peer) {
      this.transfers.set(req.fileId, req.tried.size ? { status: 'failed', reason: 'Nobody online has this file right now.' } : { status: 'missing' });
      return this.notify();
    }
    req.tried.add(peer);
    req.peer = peer;
    req.rid = randomId(12);
    req.abort = new AbortController();
    this.fileRequests.set(req.rid, req);
    this.transfers.set(req.fileId, { status: 'downloading', received: 0, total: Number((e.body as Record<string, unknown>).size) });
    this.sendTo(peer, { t: 'file-req', fileId: req.fileId, rid: req.rid });
    // If the peer never opens a channel, move on.
    window.setTimeout(() => {
      if (this.fileRequests.get(req.rid) === req && this.transfers.get(req.fileId)?.status === 'downloading' && (this.transfers.get(req.fileId) as { received: number }).received === 0) {
        this.fileRequests.delete(req.rid);
        this.requestFrom(req);
      }
    }, 20_000);
    this.notify();
  }

  private onFileUnavailable(rid: string) {
    const req = this.fileRequests.get(rid);
    if (!req) return;
    this.fileRequests.delete(rid);
    this.requestFrom(req);
  }

  cancelDownload(fileId: string) {
    for (const req of this.fileRequests.values()) if (req.fileId === fileId) req.abort.abort();
  }

  private resumeDownloads() {
    for (const e of this.byFile.values()) {
      if (e.author === this.me || this.haveFiles.has((e.body as unknown as FileBody).fileId)) continue;
      const b = e.body as unknown as FileBody;
      const t = this.transfers.get(b.fileId);
      const accepted = e.conv.startsWith('g:') || this.contacts.get(e.author)?.state === 'contact';
      if (accepted && b.size <= AUTO_DOWNLOAD_LIMIT && (!t || t.status === 'missing')) void this.download(b.fileId);
    }
  }

  private onFileChannel(s: ChatSession, channel: RTCDataChannel) {
    const rid = channel.label.slice(5);
    const req = this.fileRequests.get(rid);
    if (!req || req.peer !== s.peerId) return channel.close();
    const e = this.byFile.get(req.fileId);
    if (!e) return channel.close();
    const b = e.body as unknown as FileBody;
    receiveFile(
      channel,
      { size: b.size, sha256: b.sha256 },
      (received) => {
        this.transfers.set(req.fileId, { status: 'downloading', received, total: b.size });
        this.notify();
      },
      req.abort.signal,
    )
      .then(async (blob) => {
        this.fileRequests.delete(rid);
        if (e.kind === 'image' && !(await isRealImage(blob))) {
          this.transfers.set(req.fileId, { status: 'failed', reason: "This file isn't a valid image." });
          return this.notify();
        }
        if ((e.body as Record<string, unknown>).video === true && !(await isRealVideo(blob))) {
          this.transfers.set(req.fileId, { status: 'failed', reason: "This file isn't a valid video." });
          return this.notify();
        }
        await db.put('files', { fileId: req.fileId, blob });
        this.haveFiles.add(req.fileId);
        this.transfers.set(req.fileId, { status: 'done' });
        this.notify();
      })
      .catch((err) => {
        this.fileRequests.delete(rid);
        if (err instanceof TransferCancelled) {
          this.transfers.set(req.fileId, { status: 'cancelled' });
          this.notify();
        } else {
          this.requestFrom(req);
        }
      });
  }

  private async serveFile(s: ChatSession, fileId: string, rid: string) {
    const e = this.byFile.get(fileId);
    if (!e || !this.mayRead(s.peerId, e.conv) || !/^[A-Za-z0-9_-]{8,32}$/.test(rid)) {
      return void s.send({ t: 'file-na', rid });
    }
    const rec = await db.get<{ fileId: string; blob: Blob }>('files', fileId);
    if (!rec) return void s.send({ t: 'file-na', rid });
    const channel = s.openFileChannel(`file:${rid}`);
    // Through the server, keep less in flight so a big file doesn't pile up there.
    const limits = s.viaServer ? { high: 512 * 1024, low: 128 * 1024 } : undefined;
    // Progress for my own messages ("Sending 40%"), with cancel.
    const mine = e.author === this.me;
    const abort = new AbortController();
    let m = this.uploads.get(fileId);
    if (mine) {
      if (!m) this.uploads.set(fileId, (m = new Map()));
      m.set(rid, { peer: s.peerId, sent: 0, total: rec.blob.size, abort });
    }
    let last = 0;
    const done = () => {
      m?.delete(rid);
      if (m && !m.size) this.uploads.delete(fileId);
      if (mine) this.notify();
    };
    sendFile(channel, rec.blob, s.maxChunk, limits, (sent) => {
      const u = m?.get(rid);
      if (!u) return;
      u.sent = sent;
      if (Date.now() - last > 250) {
        last = Date.now();
        this.notify();
      }
    }, abort.signal)
      .catch(() => channel.close())
      .finally(done);
  }

  // ------------------------------------------------------ conversations

  private ensureDm(peer: UserId, state: 'contact' | 'request'): Conversation {
    const id = dmId(this.me, peer);
    const existing = this.convs.get(id);
    if (!this.contacts.has(peer)) {
      this.saveContact({ userId: peer, state, addedAt: Date.now(), pub: this.sessions.get(peer)?.peerKey ?? undefined });
      this.refreshWatch();
    }
    if (existing) return existing;
    const conv: Conversation = {
      id,
      type: 'dm',
      peerId: peer,
      pinned: false,
      muted: false,
      archived: false,
      unread: 0,
      lastTs: Date.now(),
      createdAt: Date.now(),
    };
    this.saveConv(conv);
    return conv;
  }

  /** "Reply privately": the direct chat to open, and the group message to quote there. */
  pendingReply: { conv: ConvId; id: string } | null = null;

  /** Opens my direct chat with the author of a group message, quoting it. Returns the chat to open. */
  replyPrivately(e: StoredEvent): ConvId | null {
    if (!e.conv.startsWith('g:') || e.author === this.me || e.local.revoked) return null;
    const dm = this.startDirectChat(e.author);
    if (dm) this.pendingReply = { conv: dm, id: e.id };
    return dm;
  }

  startDirectChat(peer: UserId): ConvId | null {
    if (peer === this.me) {
      this.ensureSelfChat();
      return this.selfConvId;
    }
    const c = this.contacts.get(peer);
    if (c?.state === 'request') this.saveContact({ ...c, state: 'contact' });
    let conv = this.ensureDm(peer, 'contact');
    if (conv.hidden) {
      conv = { ...conv, hidden: false, lastTs: Date.now() };
      this.saveConv(conv);
    }
    this.refreshWatch();
    this.maybeConnect(peer);
    void this.lookupUsers([peer]);
    this.notify();
    return conv.id;
  }

  private acceptIfRequest(conv: ConvId) {
    const c = this.convs.get(conv);
    if (c?.type === 'dm') {
      const contact = this.contacts.get(c.peerId!);
      if (contact?.state === 'request') this.acceptRequest(c.peerId!);
    }
  }

  acceptRequest(peer: UserId) {
    const c = this.contacts.get(peer);
    if (!c) return;
    this.saveContact({ ...c, state: 'contact' });
    const conv = dmId(this.me, peer);
    if (this.activeConv === conv) {
      this.markRead(conv);
      this.sendHere(); // now they may see I'm here
    }
    this.resumeDownloads();
    this.notify();
  }

  blockUser(peer: UserId) {
    const c = this.contacts.get(peer) ?? { userId: peer, addedAt: Date.now(), state: 'blocked' as const };
    this.saveContact({ ...c, state: 'blocked' });
    this.sessions.get(peer)?.close('blocked');
    this.notify();
  }

  unblockUser(peer: UserId) {
    const c = this.contacts.get(peer);
    if (!c) return;
    this.saveContact({ ...c, state: 'contact' });
    this.refreshWatch();
    this.maybeConnect(peer);
    this.notify();
  }

  updateConv(conv: ConvId, patch: Partial<Pick<Conversation, 'pinned' | 'muted' | 'archived' | 'mutedUntil' | 'background'>>) {
    const c = this.convs.get(conv);
    if (c) {
      const next = { ...c, ...patch };
      if ('muted' in patch && !patch.mutedUntil) delete next.mutedUntil;
      if (patch.background === undefined && 'background' in patch) delete next.background;
      this.saveConv(next);
    }
    this.notify();
  }

  /** Mute a chat until a time (null: until I unmute it). */
  muteUntil(conv: ConvId, until: number | null) {
    this.updateConv(conv, until ? { muted: true, mutedUntil: until } : { muted: true });
  }

  /** Unmutes chats whose "muted until" time has passed. */
  private checkMutes() {
    const now = Date.now();
    for (const c of this.convs.values()) if (c.muted && c.mutedUntil && c.mutedUntil <= now) this.updateConv(c.id, { muted: false });
  }

  // ---------------------------------------------------------- here now

  /**
   * Tells the people in the open chat I'm looking at it (and again every
   * HERE_PING_MS), or that I left. Only sent while the app is in front.
   */
  private sendHere(refresh = false, conv: ConvId | null = this.activeConv, on = document.visibilityState === 'visible') {
    if (!conv || this.isSelfChat(conv)) return;
    if (conv.startsWith('dm:')) {
      const peer = this.convs.get(conv)?.peerId;
      if (!peer || this.contacts.get(peer)?.state !== 'contact') return;
    }
    if (refresh && !on) return;
    for (const p of this.participants(conv)) if (p !== this.me) this.sendTo(p, { t: 'here', conv, on });
  }

  private onHere(peer: UserId, conv: ConvId, on: boolean) {
    if (!this.participants(conv).includes(peer)) return;
    let m = this.here.get(conv);
    if (!m) this.here.set(conv, (m = new Map()));
    if (on) m.set(peer, Date.now() + HERE_TTL_MS);
    else m.delete(peer);
    this.notify();
    if (on) window.setTimeout(() => this.notify(), HERE_TTL_MS + 50);
  }

  /** People who have this chat open right now. */
  hereIn(conv: ConvId): UserId[] {
    const now = Date.now();
    return [...(this.here.get(conv) ?? [])].filter(([u, until]) => until > now && this.peerStatus(u) !== 'offline').map(([u]) => u);
  }

  // -------------------------------------------------------------- mailbox
  //
  // Someone isn't connected: their messages (and my delivered / read ticks)
  // are locked for their device and left on the server until they collect
  // them. See lib/mailbox.ts and server/src/chat/mailbox.ts.

  private box: BoxKey | null = null;
  private boxPublished = false;
  private mailTimers = new Map<string, number>();
  private fetchingMail = false;
  private receiptMailTimers = new Map<UserId, number>();

  /** My mailbox key (from the login code when there is one), published in my profile. */
  private async ensureBoxKey() {
    if (!mailboxSupported || !this.identity || !this.profile) return;
    try {
      if (!this.box) {
        const seed = this.identity.loginCode ? base32Decode(this.identity.loginCode.slice(0, 24)) : null;
        if (seed) this.box = await boxKeyFromSeed(seed);
        else {
          const saved = await db.get<{ priv: string; pub: string }>('kv', 'boxKey');
          if (saved) this.box = { priv: fromB64url(saved.priv), pub: saved.pub };
          else {
            this.box = await randomBoxKey();
            await db.put('kv', { priv: b64url(this.box.priv), pub: this.box.pub }, 'boxKey');
          }
        }
      }
      // Make sure contacts (and the account directory) have it.
      if (this.profile.boxKey !== this.box.pub) await this.updateProfile({ boxKey: this.box.pub });
      else if (!this.boxPublished) void this.signaling?.updateProfile(this.profile);
      this.boxPublished = true;
    } catch {
      this.box = null;
    }
  }

  private boxKeyOf(userId: UserId): string | null {
    const k = this.profiles.get(userId)?.boxKey;
    return isBoxKey(k) ? k : null;
  }

  /** After a moment (a direct connection may be opening), leave it in their mailbox if it still hasn't gone. */
  private queueMail(peer: UserId, id: string) {
    if (!mailboxSupported || peer === this.me) return;
    const key = `${peer}|${id}`;
    if (this.mailTimers.has(key)) return;
    const wait = this.presence.get(peer) ? 6000 : 1500;
    this.mailTimers.set(
      key,
      window.setTimeout(() => {
        this.mailTimers.delete(key);
        void this.mailOne(peer, id);
      }, wait),
    );
  }

  private async mailOne(peer: UserId, id: string) {
    const e = this.byId.get(id);
    if (!e || e.local.deleted || e.local.expired || !this.identity || !this.signaling) return;
    if (e.local.mailed?.includes(peer) || e.local.receipts[peer]) return;
    // Connected after all: send it directly.
    if (this.sendTo(peer, { t: 'event', e: stripEvent(e) })) return this.markSent(e);
    let pub = this.boxKeyOf(peer);
    if (!pub) {
      await this.lookupUsers([peer]);
      pub = this.boxKeyOf(peer);
    }
    if (!pub) return; // their app doesn't have a mailbox yet: it goes when you're both online
    try {
      const env = await seal(pub, JSON.stringify({ t: 'event', e: stripEvent(e) }), `${this.me}>${peer}`);
      const r = await this.signaling.mailPut(peer, env);
      if (!('id' in r)) return;
      e.local.mailed = [...(e.local.mailed ?? []), peer];
      this.markSent(e);
      this.notify();
    } catch {
      /* stays waiting; tried again next time */
    }
  }

  /** My messages that haven't reached someone yet go to their mailboxes (after reconnecting, or a restart). */
  private async mailPending() {
    if (!mailboxSupported) return;
    const cut = Date.now() - MESSAGE_LIFETIME_MS;
    for (const list of this.events.values()) {
      for (const e of list) {
        // Everything of mine (reactions, edits, votes too), so nothing is skipped later for arriving late.
        if (e.author !== this.me || e.local.deleted || e.local.expired || e.ts < cut || this.isSelfChat(e.conv)) continue;
        for (const p of this.participants(e.conv)) {
          if (p === this.me || e.local.receipts[p] || e.local.mailed?.includes(p)) continue;
          if (this.sessions.get(p)?.state === 'open') continue;
          await this.mailOne(p, e.id);
        }
      }
    }
  }

  /** Delivered / read ticks for someone who isn't connected: by mailbox, a few seconds later. */
  private queueReceiptMail(peer: UserId) {
    if (!mailboxSupported || this.receiptMailTimers.has(peer)) return;
    this.receiptMailTimers.set(
      peer,
      window.setTimeout(() => {
        this.receiptMailTimers.delete(peer);
        void this.mailReceipts(peer);
      }, 4000),
    );
  }

  private async mailReceipts(peer: UserId) {
    const list = this.receiptQueue.get(peer);
    if (!list?.length || !this.signaling) return;
    if (this.sessions.get(peer)?.state === 'open') return this.flushReceipts(peer);
    const pub = this.boxKeyOf(peer);
    if (!pub) return;
    const items = list.slice(0, 500);
    try {
      const env = await seal(pub, JSON.stringify({ t: 'receipt', items }), `${this.me}>${peer}`);
      const r = await this.signaling.mailPut(peer, env);
      if (!('id' in r)) return;
      const rest = (this.receiptQueue.get(peer) ?? []).filter((x) => !items.some((i) => i.id === x.id && i.status === x.status));
      if (rest.length) this.receiptQueue.set(peer, rest);
      else this.receiptQueue.delete(peer);
      void db.put('kv', Object.fromEntries(this.receiptQueue), 'receipts');
    } catch {
      /* try again later */
    }
  }

  /** Collects my mail: opens it, checks it like any message, then lets the server delete it. */
  async fetchMail() {
    if (!mailboxSupported || this.fetchingMail || !this.signaling || !this.identity) return;
    if (!this.box) await this.ensureBoxKey();
    if (!this.box) return;
    this.fetchingMail = true;
    try {
      for (let round = 0; round < 10; round++) {
        const mail = await this.signaling.mailFetch();
        if (!mail.length) break;
        const done: string[] = [];
        for (const m of mail) {
          try {
            const msg = JSON.parse(await open(this.box, m.env, `${m.from}>${this.me}`)) as { t?: string; e?: ChatEvent; items?: unknown };
            if (msg.t === 'event' && msg.e && msg.e.author === m.from) {
              // A first message from someone new: get their key from the directory.
              if (msg.e.conv?.startsWith('dm:') && !this.knownKey(m.from)) await this.lookupUsers([m.from]);
              await this.ingest(msg.e, m.from);
            } else if (msg.t === 'receipt' && Array.isArray(msg.items)) {
              this.onReceipts(m.from, msg.items as { id: string; status: ReceiptStatus }[]);
            }
          } catch {
            /* not for this key, or changed on the way: dropped */
          }
          done.push(m.id);
        }
        await this.signaling.mailAck(done);
        if (mail.length < 300) break;
      }
    } finally {
      this.fetchingMail = false;
      this.notify();
    }
  }

  // --------------------------------------------------------------- polls

  async sendPoll(conv: ConvId, q: string, options: string[], multi: boolean) {
    if (!conv.startsWith('g:')) return;
    const err = this.canPost(conv);
    if (err) return this.toast(err, 'error');
    const opts = options.map((o) => o.trim().slice(0, POLL_MAX_OPTION)).filter(Boolean).slice(0, POLL_MAX_OPTIONS);
    const question = q.trim().slice(0, POLL_MAX_Q);
    if (!question || opts.length < 2) return this.toast('A poll needs a question and at least 2 options.', 'error');
    await this.publish(await this.makeEvent(conv, 'poll', { q: question, options: opts, ...(multi ? { multi: true } : {}) }));
  }

  /** Votes per option, who voted for what, and my own choices. Only people in the group count. */
  pollResults(poll: StoredEvent): { counts: number[]; voters: UserId[][]; mine: number[]; total: number } {
    const n = Array.isArray(poll.body.options) ? (poll.body.options as unknown[]).length : 0;
    const multi = poll.body.multi === true;
    const counts = Array.from({ length: n }, () => 0);
    const voters: UserId[][] = Array.from({ length: n }, () => []);
    const members = new Set(this.participants(poll.conv));
    let mine: number[] = [];
    let total = 0;
    for (const [u, v] of this.pollVotes.get(poll.id) ?? []) {
      if (!members.has(u)) continue;
      const choices = v.choices.filter((c) => c < n).slice(0, multi ? n : 1);
      if (!choices.length) continue;
      total++;
      if (u === this.me) mine = choices;
      for (const c of choices) {
        counts[c]++;
        voters[c].push(u);
      }
    }
    return { counts, voters, mine, total };
  }

  /** Tap an option: pick it (single choice), add or remove it (multiple), or tap your pick again to take your vote back. */
  async votePoll(poll: StoredEvent, option: number) {
    if (poll.kind !== 'poll' || poll.local.revoked) return;
    const err = this.canPost(poll.conv);
    if (err) return this.toast(err, 'error');
    const mine = this.pollResults(poll).mine;
    const choices =
      poll.body.multi === true
        ? mine.includes(option)
          ? mine.filter((c) => c !== option)
          : [...mine, option].sort((a, b) => a - b)
        : mine.includes(option)
          ? []
          : [option];
    await this.publish(await this.makeEvent(poll.conv, 'poll-vote', { target: poll.id, choices }));
  }

  // --------------------------------------------------------- shared pet

  petOf(conv: ConvId) {
    return this.pets.get(conv) ?? null;
  }

  petActsOf(conv: ConvId): PetActEvent[] {
    const cut = Date.now() - MESSAGE_LIFETIME_MS;
    return (this.petActs.get(conv) ?? []).filter((x) => x.ts > cut);
  }

  /** 0–100, shared by both people. */
  petFullness(conv: ConvId): number {
    const pet = this.pets.get(conv);
    if (!pet) return 0;
    return fullness(
      this.petActsOf(conv)
        .filter((x) => x.act.a === 'feed')
        .map((x) => x.ts),
      pet.since,
    );
  }

  /** Adopt a pet in a direct chat, or switch to another one. Both people see it. */
  async setPet(conv: ConvId, type: PetType) {
    if (!conv.startsWith('dm:') || this.isSelfChat(conv)) return;
    const err = this.canPost(conv);
    if (err) return this.toast(err, 'error');
    if (this.pets.get(conv)?.type === type) return;
    const e = await this.publish(await this.makeEvent(conv, 'pet', { type }));
    emitPet(e);
  }

  /** Seconds until I can do this again (0: now). Stops feeding and feeling spam. */
  petWait(conv: ConvId, a: PetAct['a']): number {
    const gap = a === 'feed' ? FEED_COOLDOWN_MS : a === 'feel' ? FEEL_COOLDOWN_MS : PLAY_COOLDOWN_MS;
    const last = [...(this.petActs.get(conv) ?? [])].reverse().find((x) => x.author === this.me && x.act.a === a);
    return last ? Math.max(0, Math.ceil((last.ts + gap - Date.now()) / 1000)) : 0;
  }

  async petAct(conv: ConvId, act: PetAct) {
    if (!this.pets.get(conv)) return;
    const err = this.canPost(conv);
    if (err) return this.toast(err, 'error');
    const wait = this.petWait(conv, act.a);
    if (wait) return this.toast(act.a === 'feed' ? `Your pet just ate. Try again in ${wait}s.` : `Give it a moment (${wait}s).`);
    const e = await this.publish(await this.makeEvent(conv, 'pet-act', act as unknown as Record<string, unknown>));
    emitPet(e);
  }

  // --------------------------------------------------------- spotlight

  /** The message in the spotlight in this chat, if it's still on. */
  spotlightOf(conv: ConvId): { event: StoredEvent; spot: Spotlight } | null {
    const spot = this.spotlights.get(conv);
    if (!spot || !spot.target || spot.until <= Date.now()) return null;
    const event = this.byId.get(spot.target);
    if (!event || event.conv !== conv || event.local.deleted || event.local.revoked || event.local.expired || !isMessage(event)) return null;
    return { event, spot };
  }

  /** Puts a message in the spotlight for `ms`, or clears it (target null). Everyone in the chat sees it. */
  async setSpotlight(conv: ConvId, target: string | null, ms = 0) {
    const err = this.canPost(conv);
    if (err) return this.toast(err, 'error');
    const until = target ? Date.now() + Math.min(ms, 3 * 86_400_000) : 0;
    await this.publish(await this.makeEvent(conv, 'spotlight', { target, until }));
  }

  // ------------------------------------------------------- chat lock

  /** The admin reset my PIN: a PIN set before then is removed, with the chat locks and app PIN. */
  applyPinReset(at: number) {
    const cfg = this.settings.chatLock;
    if (!cfg || (cfg.setAt ?? 0) >= at) return;
    for (const c of this.convs.values()) if (c.locked) this.setConvLocked(c.id, false);
    void this.updateSettings({ chatLock: null, appLock: false });
    this.toast('The admin reset your PIN. Set a new one in Settings → Privacy.', 'success');
  }

  isLocked(conv: ConvId) {
    return !!this.convs.get(conv)?.locked && !!this.settings.chatLock && !this.unlocked.has(conv);
  }

  hasLock(conv: ConvId) {
    return !!this.convs.get(conv)?.locked && !!this.settings.chatLock;
  }

  setConvLocked(conv: ConvId, locked: boolean) {
    const c = this.convs.get(conv);
    if (!c) return;
    const next = { ...c };
    if (locked) next.locked = true;
    else delete next.locked;
    this.saveConv(next);
    if (locked) this.unlocked.add(conv); // you're in it now; locks when you leave
    this.notify();
  }

  unlockConv(conv: ConvId) {
    this.unlocked.add(conv);
    this.notify();
  }

  /** Locks every locked chat again (app hidden, idle lock, or leaving it). */
  relockChats() {
    if (!this.unlocked.size) return;
    this.unlocked.clear();
    this.notify();
  }

  // ------------------------------------------------- retry & forward

  /** A group message that @mentions me (by name or with @everyone). */
  mentionsMe(e: StoredEvent): boolean {
    if (e.kind !== 'text' || e.author === this.me || !e.conv.startsWith('g:')) return false;
    const b = e.body as Record<string, unknown>;
    return b.everyone === true || (Array.isArray(b.mentions) && b.mentions.includes(this.me));
  }

  /** The people a message mentions (for highlighting), and whether it was @everyone. */
  mentionsOf(e: StoredEvent): { users: UserId[]; everyone: boolean } {
    const b = e.body as Record<string, unknown>;
    return { users: Array.isArray(b.mentions) ? (b.mentions as UserId[]) : [], everyone: b.everyone === true };
  }

  /** My message that hasn't reached anyone for a while. */
  isStuck(e: StoredEvent) {
    return e.author === this.me && !this.isSelfChat(e.conv) && this.deliveryOf(e) === 'waiting' && Date.now() - e.ts > STUCK_AFTER_MS;
  }

  /** "Retry" on an unsent message: reconnect to everyone in the chat now; it goes out as soon as a connection opens. */
  retrySend(e: StoredEvent) {
    const others = this.participants(e.conv).filter((u) => u !== this.me);
    let sent = false;
    for (const p of others) {
      if (this.sendTo(p, { t: 'event', e: stripEvent(e) })) sent = true;
      else this.retryPeer(p);
    }
    if (sent) this.markSent(e);
    else {
      const offline = others.filter((u) => this.peerStatus(u) === 'offline');
      this.toast(
        offline.length === others.length
          ? `${others.length === 1 ? this.nameOf(others[0]).split(' ')[0] + ' is' : 'Everyone is'} offline. It will be sent when they're back.`
          : 'Trying again…',
      );
    }
    this.notify();
  }

  /** Sends copies of messages to other chats. Photos and files need to be on this device. */
  async forward(ids: string[], convs: ConvId[], comment = '') {
    let skipped = 0;
    if (comment.trim()) for (const conv of convs) await this.sendText(conv, comment);
    const list = ids.map((id) => this.byId.get(id)).filter((x): x is StoredEvent => !!x && isMessage(x) && !x.local.revoked).sort((a, b) => a.ts - b.ts);
    for (const conv of convs) {
      for (const x of list) {
        const b = x.body as Record<string, unknown>;
        if (b.viewOnce === true || b.secret === true) {
          skipped++;
          continue;
        }
        this.fwdTag = Math.min(999, (Number(b.fwd) || 0) + 1);
        try {
        if (x.kind === 'text') await this.sendText(conv, this.textOf(x));
        else if (x.kind === 'gif') await this.sendGif(conv, { id: String(b.id), url: String(b.url), width: Number(b.width), height: Number(b.height), title: b.title as string | undefined }, !!b.sticker);
        else if (x.kind === 'location') await this.sendLocation(conv, b as unknown as LocationBody);
        else if (x.kind === 'image' || x.kind === 'file') {
          const fb = b as unknown as FileBody;
          const rec = await db.get<{ fileId: string; blob: Blob }>('files', fb.fileId);
          if (!rec) {
            skipped++;
            continue;
          }
          await this.sendFiles(conv, [new File([rec.blob], fb.name, { type: fb.type })], x.kind === 'image' ? 'image' : 'document', fb.caption ?? '');
        } else skipped++;
        } finally {
          this.fwdTag = null;
        }
      }
    }
    if (skipped) this.toast(`${skipped} item${skipped === 1 ? " couldn't" : "s couldn't"} be forwarded (secret, view once, calls, or files not on this device).`);
  }

  // ------------------------------------------------------- upload progress

  /** Bytes sent of my file, across everyone downloading it right now. */
  uploadOf(fileId: string): { sent: number; total: number } | null {
    const m = this.uploads.get(fileId);
    if (!m?.size) return null;
    let sent = 0;
    let total = 0;
    for (const u of m.values()) {
      sent += u.sent;
      total += u.total;
    }
    return { sent, total };
  }

  cancelUpload(fileId: string) {
    for (const u of this.uploads.get(fileId)?.values() ?? []) u.abort.abort();
  }

  /** Removes message content from this device. Sequence numbers are kept so sync doesn't re-download them. */
  async deleteLocal(ids: string[]) {
    for (const id of ids) {
      const e = this.byId.get(id);
      if (!e || !isMessage(e)) continue;
      if (e.kind === 'image' || e.kind === 'file') await this.dropFile((e.body as unknown as FileBody).fileId);
      e.local.deleted = true;
      e.body = {};
      this.queueWrite('events', e.id, e);
    }
    this.notify();
  }

  // ------------------------------------------------------------ reactions

  /** Counts per reaction and my own, for a message. */
  /** Reactions on a message: counts and who, per reaction (quick ones first, then other emoji in the order they came). */
  reactionsOf(id: string): { counts: Record<string, number>; who: Record<string, UserId[]>; mine: Reaction | null; order: Reaction[] } {
    const counts: Record<string, number> = {};
    const who: Record<string, UserId[]> = {};
    const custom: string[] = [];
    let mine: Reaction | null = null;
    const list = [...(this.reactions.get(id) ?? [])].sort((a, b) => a[1].ts - b[1].ts);
    for (const [author, v] of list) {
      if (!v.r) continue;
      counts[v.r] = (counts[v.r] ?? 0) + 1;
      (who[v.r] ??= []);
      // Me first, then others in the order they reacted.
      if (author === this.me) who[v.r].unshift(author);
      else who[v.r].push(author);
      if (author === this.me) mine = v.r;
      if (!REACTIONS.some((q) => q.id === v.r) && !custom.includes(v.r)) custom.push(v.r);
    }
    const order = [...REACTIONS.map((q) => q.id).filter((q) => counts[q]), ...custom];
    return { counts, who, mine, order };
  }


  // ------------------------------------------------------------- edits

  /** A text message's current text (its author's latest edit, if any). */
  textOf(e: StoredEvent): string {
    const ed = this.edits.get(e.id);
    return ed && ed.author === e.author ? ed.text : String((e.body as Record<string, unknown>).text ?? '');
  }

  isEdited(e: StoredEvent): boolean {
    return this.edits.get(e.id)?.author === e.author;
  }

  /** Only my own normal text messages can be edited (not secret, view-once or deleted ones). */
  canEdit(e: StoredEvent): boolean {
    return e.author === this.me && e.kind === 'text' && !e.local.revoked && !e.local.expired && !e.body.viewOnce;
  }

  async editMessage(e: StoredEvent, text: string) {
    const t = text.trim();
    if (!this.canEdit(e) || !t || t === this.textOf(e)) return;
    const err = this.canPost(e.conv);
    if (err) return this.toast(err, 'error');
    await this.publish(await this.makeEvent(e.conv, 'edit', { target: e.id, text: t.slice(0, MAX_TEXT) }));
  }

  // ------------------------------------------------------------ voice calls

  /**
   * Starts a voice call in a chat: creates a private voice room sized for the
   * chat and posts a "Voice call" message everyone in it can join from.
   * Returns the room code, or null if it couldn't start.
   */
  async startVoiceCall(conv: ConvId): Promise<string | null> {
    const err = this.canPost(conv) ?? this.promiseLockText(conv);
    if (err) {
      this.toast(err, 'error');
      return null;
    }
    const c = this.convs.get(conv);
    const people = c?.type === 'group' ? (this.group(c)?.members.size ?? 2) : 2;
    const max = [2, 4, 6, 8, 10, 15, 20].find((n) => n >= people) ?? 20;
    try {
      const { RoomClient } = await import('../../mic/lib/room');
      const res = await RoomClient.createRoom({
        name: (c ? this.convTitle(c) : 'Voice call').slice(0, 60),
        description: '',
        maxParticipants: max,
        visibility: 'private',
        expiryMinutes: 120,
      });
      await this.publish(await this.makeEvent(conv, 'voice', { code: res.code }));
      this.acceptIfRequest(conv);
      return res.code;
    } catch (e) {
      const code = (e as { code?: string }).code;
      this.toast(
        code === 'DISABLED' ? 'Voice calls are switched off right now. Try again later.' : code === 'RATE_LIMITED' ? 'Too many calls started. Try again in a few minutes.' : "Couldn't start the call. Check your connection and try again.",
        'error',
      );
      return null;
    }
  }

  // ------------------------------------------------------------ hugs & promises

  async sendGesture(conv: ConvId, kind: Gesture) {
    if (!conv.startsWith('dm:')) return;
    const err = this.canPost(conv) ?? this.promiseLockText(conv);
    if (err) return this.toast(err, 'error');
    const e = await this.publish(await this.makeEvent(conv, kind, {}));
    e.local.played = true; // the sender sees it as it's sent
    this.queueWrite('events', e.id, e);
    this.acceptIfRequest(conv);
  }

  /** A received hug or slap in this chat that hasn't been shown full-screen yet. */
  unplayedGesture(conv: ConvId): StoredEvent | undefined {
    return this.eventsOf(conv).find((x) => (x.kind === 'hug' || x.kind === 'slap' || x.kind === 'knock') && x.author !== this.me && !x.local.played && !x.local.revoked);
  }

  // ------------------------------------------------------------- like meter

  /** Likes and dislikes `author` gave in the direct chat with `peer` (mine include taps not sent yet). */
  meterOf(peer: UserId, author: UserId): Meter {
    const list = this.meters.get(dmId(this.me, peer))?.get(author) ?? [];
    // After an admin reset of the receiver, only what was given since then counts.
    const reset = this.meterResets.get(author === this.me ? peer : this.me) ?? 0;
    let likes = 0, dislikes = 0, baseLikes = 0, baseDislikes = 0;
    for (const x of list) {
      likes = Math.max(likes, x.likes);
      dislikes = Math.max(dislikes, x.dislikes);
      if (x.ts <= reset) {
        baseLikes = Math.max(baseLikes, x.likes);
        baseDislikes = Math.max(baseDislikes, x.dislikes);
      }
    }
    const pending = author === this.me ? this.meterPending.get(peer) : undefined;
    return { likes: likes - baseLikes + (pending?.likes ?? 0), dislikes: dislikes - baseDislikes + (pending?.dislikes ?? 0) };
  }

  /** Raw running totals I've published for this person (the base new taps are added to). */
  private meterTotals(peer: UserId): Meter {
    const list = this.meters.get(dmId(this.me, peer))?.get(this.me) ?? [];
    const p = this.meterPending.get(peer);
    return {
      likes: list.reduce((n, x) => Math.max(n, x.likes), 0) + (p?.likes ?? 0),
      dislikes: list.reduce((n, x) => Math.max(n, x.dislikes), 0) + (p?.dislikes ?? 0),
    };
  }

  /** The admin cleared someone's likes and dislikes (live notice, their profile, or my own account). */
  private setMeterReset(userId: UserId, at: number | undefined) {
    if (!at || at <= (this.meterResets.get(userId) ?? 0)) return;
    this.meterResets.set(userId, at);
    void db.put('kv', Object.fromEntries(this.meterResets), 'meterResets');
    this.notify();
  }


  /** One more like or dislike for this person. Taps in quick succession go out as one update. */
  bumpMeter(peer: UserId, which: 'like' | 'dislike') {
    const conv = dmId(this.me, peer);
    if (!this.convs.has(conv) || this.canPost(conv)) return;
    const p = this.meterPending.get(peer) ?? { likes: 0, dislikes: 0 };
    if (which === 'like') p.likes++;
    else p.dislikes++;
    this.meterPending.set(peer, p);
    this.notify();
    window.clearTimeout(this.meterTimers.get(peer));
    this.meterTimers.set(peer, window.setTimeout(() => void this.flushMeter(peer), 700));
  }

  private async flushMeter(peer: UserId) {
    this.meterTimers.delete(peer);
    if (!this.meterPending.has(peer)) return;
    // Totals stay cumulative (they only grow); a reset is applied when counting, not here.
    const total = this.meterTotals(peer);
    this.meterPending.delete(peer);
    await this.publish(await this.makeEvent(dmId(this.me, peer), 'meter', { likes: total.likes, dislikes: total.dislikes }));
  }

  markPlayed(e: StoredEvent) {
    if (e.local.played) return;
    e.local.played = true;
    this.queueWrite('events', e.id, e);
  }

  /** Asks the other person to promise something. The chat pauses until they answer Yes or No. */
  async sendPromise(conv: ConvId, text: string) {
    const t = text.trim().slice(0, 1000);
    if (!t || !conv.startsWith('dm:')) return;
    const err = this.canPost(conv) ?? this.promiseLockText(conv);
    if (err) return this.toast(err, 'error');
    await this.publish(await this.makeEvent(conv, 'promise', { text: t }));
    this.acceptIfRequest(conv);
  }

  /** Who answered a promise, and how. The first valid answer counts: Yes / No from the other person, cancel from the asker. */
  promiseStatus(p: StoredEvent): PromiseStatus {
    const replies = [...(this.promiseReplies.get(p.id) ?? [])].sort((a, b) => a.ts - b.ts);
    for (const r of replies) {
      if (r.answer === 'cancel' ? r.author === p.author : r.author !== p.author) return { status: r.answer, by: r.author, ts: r.ts };
    }
    return { status: 'pending' };
  }

  /** The unanswered promise that pauses this chat, if any. */
  openPromise(conv: ConvId): StoredEvent | null {
    if (!conv.startsWith('dm:')) return null;
    const list = this.eventsOf(conv);
    for (let i = list.length - 1; i >= 0; i--) {
      const x = list[i];
      if (x.kind === 'promise' && !x.local.revoked && this.promiseStatus(x).status === 'pending') return x;
    }
    return null;
  }

  private promiseLockText(conv: ConvId): string | null {
    const p = this.openPromise(conv);
    if (!p) return null;
    return p.author === this.me ? `Waiting for ${this.nameOf(this.peerOf(conv)!)} to answer your promise.` : 'Answer the promise first: Yes or No.';
  }

  private peerOf(conv: ConvId): UserId | undefined {
    return this.convs.get(conv)?.peerId;
  }

  async answerPromise(p: StoredEvent, answer: PromiseAnswer) {
    if (p.kind !== 'promise' || this.promiseStatus(p).status !== 'pending') return;
    if (answer === 'cancel' ? p.author !== this.me : p.author === this.me) return;
    const err = this.canPost(p.conv);
    if (err) return this.toast(err, 'error');
    await this.publish(await this.makeEvent(p.conv, 'promise-reply', { target: p.id, answer }));
    if (answer === 'yes') emitBlast('🤝');
  }

  /** The other person's emoji, if it changed since I last saw it animate. */
  unseenMood(peer: UserId): { emoji: string; ts: number } | null {
    const conv = dmId(this.me, peer);
    const m = this.moods.get(conv)?.get(peer);
    if (!m?.e || m.ts <= (this.moodSeen.get(conv) ?? 0)) return null;
    return { emoji: m.e, ts: m.ts };
  }

  markMoodSeen(peer: UserId, ts: number) {
    const conv = dmId(this.me, peer);
    this.moodSeen.set(conv, ts);
    void db.put('kv', Object.fromEntries(this.moodSeen), 'moodSeen');
  }

  /** The emoji `author` set for the direct chat with `peer` (null when none). */
  moodIn(peer: UserId, author: UserId): string | null {
    return this.moods.get(dmId(this.me, peer))?.get(author)?.e ?? null;
  }

  /** Sets (or clears) my emoji for a direct chat; the other person sees it on my picture. */
  async setMood(peer: UserId, emoji: string | null) {
    const conv = dmId(this.me, peer);
    if (!this.convs.has(conv)) return;
    const err = this.canPost(conv);
    if (err) return this.toast(err, 'error');
    if (this.moodIn(peer, this.me) === emoji) return;
    await this.publish(await this.makeEvent(conv, 'mood', { e: emoji }));
    if (emoji) emitBlast(emoji);
  }

  /** One reaction per person: picking another replaces it, picking the same removes it. */
  async react(target: StoredEvent, r: Reaction) {
    if (!isMessage(target) || target.local.revoked) return;
    const err = this.canPost(target.conv);
    if (err) return this.toast(err, 'error');
    // An emoji that matches a quick reaction counts as that one (one 👍 chip, not two).
    const id = REACTIONS.find((q) => q.emoji === r)?.id ?? r;
    if (!REACTIONS.some((q) => q.id === id) && !isOneEmoji(id)) return;
    const next = this.reactionsOf(target.id).mine === id ? null : id;
    await this.publish(await this.makeEvent(target.conv, 'react', { target: target.id, r: next }));
    // 👍 / 👎 on someone's message also counts on their profile's like meter (in my chat with them).
    if ((next === 'like' || next === 'dislike') && target.author !== this.me) this.bumpMeter(target.author, next as 'like' | 'dislike');
  }

  /** Seconds left to delete one of my messages for everyone (0 = too late). */
  deleteWindowLeft(e: StoredEvent): number {
    if (e.author !== this.me || !isMessage(e) || e.local.revoked || this.isSelfChat(e.conv)) return 0;
    return Math.max(0, this.deleteWindowMs - (Date.now() - e.ts));
  }

  /** Deletes for everyone within 5 seconds of sending; afterwards only for me. Returns what happened. */
  async deleteForEveryone(id: string): Promise<'everyone' | 'me'> {
    const e = this.byId.get(id);
    if (!e) return 'me';
    if (this.deleteWindowLeft(e) <= 0) {
      await this.deleteLocal([id]);
      return 'me';
    }
    await this.publish(await this.makeEvent(e.conv, 'delete', { target: id }));
    return 'everyone';
  }

  /** "Delete chat": removes it from the list and deletes its history on this device. */
  async deleteChat(conv: ConvId) {
    const c = this.convs.get(conv);
    if (!c) return;
    if (c.groupId && this.isMember(c.groupId) && !this.groups.get(c.groupId)?.deleted) await this.leaveGroup(c.groupId).catch(() => {});
    await this.clearHistory(conv);
    if (this.isSelfChat(conv)) return; // your personal chat stays, just emptied
    const now = this.convs.get(conv)!;
    this.saveConv({ ...now, hidden: true, pinned: false, unread: 0 });
    if (this.activeConv === conv) this.activeConv = null;
    this.notify();
  }

  // --------------------------------------------------------------- purge

  /**
   * Someone's account is gone from the directory (removed after inactivity):
   * delete our direct chat and every message they sent in groups, on this device.
   */
  private async purgeUser(userId: UserId) {
    if (userId === this.me) return;
    const name = this.profiles.get(userId)?.name;
    const dm = dmId(this.me, userId);
    let removed = false;
    if (this.convs.has(dm)) {
      await this.clearHistory(dm);
      const c = this.convs.get(dm)!;
      this.saveConv({ ...c, hidden: true, pinned: false, unread: 0 });
      removed = true;
    }
    for (const [conv, list] of this.events) {
      if (!conv.startsWith('g:')) continue;
      const theirs = list.filter((e) => e.author === userId && isMessage(e) && !e.local.deleted).map((e) => e.id);
      if (theirs.length) {
        await this.deleteLocal(theirs);
        removed = true;
      }
    }
    // Out of every group too.
    if (!this.goneUsers.has(userId)) {
      this.goneUsers.add(userId);
      void db.put('kv', [...this.goneUsers], 'goneUsers');
      for (const [gid, g] of this.groups) if (g.members.has(userId)) void this.rederive(gid);
    }
    this.sessions.get(userId)?.close('purged');
    this.receiptQueue.delete(userId);
    this.contacts.delete(userId);
    void db.delete('contacts', userId);
    this.profiles.delete(userId);
    this.directoryKeys.delete(userId);
    void db.put('kv', Object.fromEntries(this.profiles), 'profiles');
    if (removed) this.toast(`Chats with ${name ?? 'a removed account'} were deleted because their account no longer exists.`);
    this.notify();
  }

  private async noteMissing(requested: UserId[], found: Set<UserId>) {
    const now = Date.now();
    let changed = false;
    for (const id of requested) {
      if (id === this.me) continue;
      if (found.has(id)) {
        if (this.missingSince.delete(id)) changed = true;
        // A deleted account is back (same ID): it's in its groups again.
        if (this.goneUsers.delete(id)) {
          void db.put('kv', [...this.goneUsers], 'goneUsers');
          for (const gid of this.groups.keys()) void this.rederive(gid);
        }
        continue;
      }
      const since = this.missingSince.get(id);
      if (!since) {
        this.missingSince.set(id, now);
        changed = true;
      } else if (now - since >= PURGE_AFTER_MISSING_MS) {
        this.missingSince.delete(id);
        changed = true;
        await this.purgeUser(id);
      }
    }
    if (changed) void db.put('kv', Object.fromEntries(this.missingSince), 'missingSince');
  }

  async clearHistory(conv: ConvId) {
    const c = this.convs.get(conv);
    if (!c) return;
    await this.deleteLocal((this.events.get(conv) ?? []).filter((e) => e.kind !== 'op').map((e) => e.id));
    this.saveConv({ ...c, clearedBefore: Date.now(), unread: 0 });
    this.notify();
  }

  private async dropFile(fileId: string) {
    this.haveFiles.delete(fileId);
    this.byFile.delete(fileId);
    const url = this.fileUrls.get(fileId);
    if (url) URL.revokeObjectURL(url);
    this.fileUrls.delete(fileId);
    await db.delete('files', fileId).catch(() => {});
  }

  // -------------------------------------------------------------- profile

  async updateProfile(patch: Partial<Omit<Profile, 'updatedAt'>>) {
    if (!this.profile) return;
    const p: Profile = { ...this.profile, ...patch, updatedAt: Date.now() };
    p.name = p.name.trim().slice(0, 60) || this.profile.name;
    p.status = p.status.trim().slice(0, 140);
    this.profile = p;
    await db.put('kv', p, 'profile');
    for (const s of this.sessions.values()) s.send({ t: 'profile', profile: p });
    void this.signaling?.updateProfile(p);
    this.notify();
  }

  async updateSettings(patch: Partial<Settings>) {
    this.settings = { ...this.settings, ...patch };
    await db.put('kv', this.settings, 'settings');
    applyAppearance(this.settings);
    this.notify();
    if ('desktopNotifications' in patch) void this.syncPush();
  }

  // ------------------------------------------------------------- web push

  /**
   * Notifications while the app is closed: subscribe this browser to Web Push
   * when desktop notifications are on (and allowed), unsubscribe when off.
   */
  async syncPush() {
    if (!this.signaling?.online || !('serviceWorker' in navigator) || !('PushManager' in window)) return;
    const reg = await navigator.serviceWorker.getRegistration().catch(() => undefined);
    if (!reg) return;
    const current = await reg.pushManager.getSubscription().catch(() => null);
    const wanted = this.settings.desktopNotifications && 'Notification' in window && Notification.permission === 'granted';
    if (!wanted) {
      if (current) {
        void this.signaling.pushUnsubscribe(current.endpoint);
        await current.unsubscribe().catch(() => {});
      }
      return;
    }
    const key = await this.signaling.pushKey();
    if (!key) return;
    const keyBytes = base64UrlBytes(key);
    let sub = current;
    // The server's key changed (new keys): the old subscription can't be used.
    const oldKey = current?.options.applicationServerKey;
    if (current && oldKey && !sameBytes(new Uint8Array(oldKey), keyBytes)) {
      await current.unsubscribe().catch(() => {});
      sub = null;
    }
    try {
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes });
      await this.signaling.pushSubscribe(sub.toJSON());
    } catch (err) {
      console.warn('[push] subscribe failed', err);
    }
  }

  private pushTimers = new Map<string, number>();

  /** I sent them a message: if their app is closed, the server pushes a notification. */
  private pushMention = new Set<string>();
  private mentionsPeer(e: ChatEvent, peer: UserId) {
    const b = e.body as Record<string, unknown>;
    return e.kind === 'text' && (b.everyone === true || (Array.isArray(b.mentions) && b.mentions.includes(peer)));
  }

  private pushFor(peer: UserId, conv: ConvId, mention = false) {
    const key = `${peer}|${conv}`;
    if (mention) this.pushMention.add(key);
    if (this.pushTimers.has(key)) return; // one request for a burst of messages
    this.pushTimers.set(
      key,
      window.setTimeout(() => {
        this.pushTimers.delete(key);
        const c = this.convs.get(conv);
        const mentioned = this.pushMention.delete(key);
        void this.signaling?.pushNotify(peer, conv, c?.type === 'group' ? this.convTitle(c) : null, mentioned);
      }, 1500),
    );
  }

  /**
   * The login code was used on another device. One device at a time: this one
   * loses access, and its chats, files and identity are erased.
   */
  private async signedInElsewhere() {
    if (this.status === 'signed-out') return;
    for (const s of this.sessions.values()) s.close('wipe');
    this.signaling?.close();
    this.signaling = null;
    for (const url of this.fileUrls.values()) URL.revokeObjectURL(url);
    await db.destroy().catch(() => {});
    this.identity = null;
    this.profile = null;
    this.status = 'signed-out';
    this.notify();
  }

  async deleteAllData(redirect = '/chat') {
    for (const s of this.sessions.values()) s.close('wipe');
    this.signaling?.close();
    for (const url of this.fileUrls.values()) URL.revokeObjectURL(url);
    await db.destroy();
    window.location.assign(redirect);
  }

  /**
   * Signs out of this device: removes the identity, chats and files stored here.
   * The account itself stays on the server, so the login code signs back in.
   */
  signOut() {
    return this.deleteAllData('/chat/login');
  }

  // --------------------------------------------------------------- groups

  async createGroup(input: { name: string; description: string; image: string | null; members: UserId[] }): Promise<ConvId> {
    const groupId = randomId(16);
    const id = `g:${groupId}`;
    this.saveConv({ id, type: 'group', groupId, pinned: false, muted: false, archived: false, unread: 0, lastTs: Date.now(), createdAt: Date.now() });
    await this.publish(
      await this.makeEvent(id, 'op', {
        op: 'create',
        name: input.name.trim().slice(0, 80),
        description: input.description.trim().slice(0, 500),
        image: input.image,
        pub: this.identity!.publicJwk,
      }),
    );
    if (input.members.length) await this.addMembers(groupId, input.members);
    return id;
  }

  private async groupOp(groupId: string, body: Record<string, unknown>) {
    const g = this.groups.get(groupId);
    if (!g?.members.has(this.me)) throw new Error("You're not a member of this group.");
    await this.publish(await this.makeEvent(`g:${groupId}`, 'op', body));
  }

  canAdd(userId: UserId): boolean {
    return !!this.knownKey(userId);
  }

  async addMembers(groupId: string, userIds: UserId[]) {
    const g = this.groups.get(groupId);
    if (!g || !this.isAdmin(groupId)) return this.toast('Only admins can add participants.', 'error');
    for (const u of userIds) {
      if (g.members.has(u)) continue;
      if (this.groups.get(groupId)!.members.size >= MAX_GROUP_MEMBERS) {
        this.toast(`Groups are limited to ${MAX_GROUP_MEMBERS} participants.`, 'error');
        break;
      }
      const pub = this.knownKey(u);
      if (!pub) {
        this.toast(`Chat with ${this.nameOf(u)} once before adding them, so their identity can be verified.`, 'error');
        continue;
      }
      await this.groupOp(groupId, { op: 'add', userId: u, pub });
      // Tell them, so they fetch the group.
      if (!this.sendTo(u, { t: 'group-hello', groupId })) this.pendingGroupHello(u, groupId);
    }
  }

  private pendingHellos = new Map<UserId, Set<string>>();

  private pendingGroupHello(peer: UserId, groupId: string) {
    const set = this.pendingHellos.get(peer) ?? new Set();
    set.add(groupId);
    this.pendingHellos.set(peer, set);
    this.maybeConnect(peer);
    const tryLater = (n: number) =>
      window.setTimeout(() => {
        if (this.sendTo(peer, { t: 'group-hello', groupId })) set.delete(groupId);
        else if (n < 30) tryLater(n + 1);
      }, 2000);
    tryLater(0);
  }

  private onGroupHello(peer: UserId, groupId: string) {
    if (!/^[A-Za-z0-9_-]{16,40}$/.test(groupId)) return;
    const id = `g:${groupId}`;
    if (!this.convs.has(id)) {
      this.saveConv({ id, type: 'group', groupId, pinned: false, muted: false, archived: false, unread: 0, lastTs: Date.now(), createdAt: Date.now() });
      this.provisional.add(id);
    }
    const s = this.sessions.get(peer);
    if (s?.state === 'open') this.requestSync(s, id);
  }

  removeMember(groupId: string, userId: UserId) {
    return this.groupOp(groupId, { op: 'remove', userId });
  }

  setRole(groupId: string, userId: UserId, role: 'admin' | 'member') {
    return this.groupOp(groupId, { op: 'role', userId, role });
  }

  /** Admins: give a member a label (empty removes it). */
  setMemberTag(groupId: string, userId: UserId, tag: string) {
    return this.groupOp(groupId, { op: 'tag', userId, tag: tag.trim().slice(0, 24) });
  }

  /** Is it this person's birthday today (on this device's calendar)? */
  isBirthday(userId: UserId): boolean {
    const b = this.profileOf(userId)?.birthday;
    if (!b) return false;
    const now = new Date();
    const today = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    // Feb 29 birthdays are celebrated on Feb 28 in other years.
    const leap = new Date(now.getFullYear(), 1, 29).getMonth() === 1;
    return b === today || (b === '02-29' && !leap && today === '02-28');
  }

  /** A member's tag in a group, if any. */
  tagOf(conv: ConvId, userId: UserId): string | undefined {
    if (!conv.startsWith('g:')) return undefined;
    return this.groups.get(conv.slice(2))?.members.get(userId)?.tag;
  }

  updateGroup(groupId: string, patch: { name?: string; description?: string; image?: string | null }) {
    return this.groupOp(groupId, patch.image === undefined ? { op: 'update', ...patch } : { op: 'update', ...patch });
  }

  /** Am I the only one left in this group? */
  isLastMember(groupId: string) {
    const g = this.groups.get(groupId);
    return !!g && g.members.size === 1 && g.members.has(this.me);
  }

  /**
   * Leave a group. Anyone can leave (admin passes to the longest-standing
   * member); the last person to leave deletes it, and its invite links stop working.
   */
  async leaveGroup(groupId: string) {
    if (this.isLastMember(groupId) && !this.groups.get(groupId)?.deleted) return this.deleteGroup(groupId);
    await this.groupOp(groupId, { op: 'leave' });
    this.announceGroups();
  }

  async deleteGroup(groupId: string) {
    await this.groupOp(groupId, { op: 'delete' });
    for (const inv of this.invites.get(groupId) ?? []) if (!inv.revoked) await this.signaling?.revokeInvite(inv.token).catch(() => {});
  }

  /** Removes a group (that I left, or that was deleted) from this device. */
  async forgetConversation(conv: ConvId) {
    const c = this.convs.get(conv);
    if (!c) return;
    await this.clearHistory(conv);
    this.saveConv({ ...c, archived: true, clearedBefore: Date.now(), unread: 0 });
    this.notify();
  }

  // -------------------------------------------------------------- invites

  invitesOf(groupId: string): LocalInvite[] {
    return (this.invites.get(groupId) ?? []).filter((i) => !i.revoked);
  }

  private saveInvites() {
    void db.put('kv', Object.fromEntries(this.invites), 'invites');
  }

  private previewOf(g: GroupState) {
    return { name: g.name, description: g.description, image: g.image && g.image.length <= 48 * 1024 ? g.image : null, memberCount: g.members.size };
  }

  async createInvite(groupId: string, opts: { expiresAt: number | null; maxUses: number | null }): Promise<LocalInvite> {
    const g = this.groups.get(groupId);
    if (!g || !this.isAdmin(groupId)) throw new Error('Only admins can create invitations.');
    if (!(await this.waitOnline()) || !this.signaling) throw new Error("You're offline. Connect to the internet to create an invitation.");
    const token = randomId(18);
    const unsigned = { v: 1 as const, groupId, token, by: this.me, expiresAt: opts.expiresAt, maxUses: opts.maxUses };
    const signedInvite: SignedInvite = { ...unsigned, sig: await sign(this.identity!, inviteSignable(unsigned)) };
    const admins = [...g.members.values()].filter((m) => m.role === 'admin').map((m) => m.userId);
    const { code } = await this.signaling.createInvite({
      groupId,
      token,
      signedInvite: signedInvite as unknown as Record<string, unknown>,
      preview: this.previewOf(g),
      managers: admins,
      expiresAt: opts.expiresAt,
      maxUses: opts.maxUses,
    });
    const inv: LocalInvite = { token, code, groupId, createdAt: Date.now(), expiresAt: opts.expiresAt, maxUses: opts.maxUses, revoked: false };
    this.invites.set(groupId, [...(this.invites.get(groupId) ?? []), inv]);
    this.saveInvites();
    this.notify();
    return inv;
  }

  async revokeInvite(groupId: string, token: string) {
    await this.signaling?.revokeInvite(token).catch(() => {});
    await this.groupOp(groupId, { op: 'revoke', token });
    this.invites.set(groupId, (this.invites.get(groupId) ?? []).map((i) => (i.token === token ? { ...i, revoked: true } : i)));
    this.saveInvites();
    this.notify();
  }

  private previewTimers = new Map<string, number>();

  private refreshInvitePreviews(groupId: string) {
    const mine = this.invitesOf(groupId);
    if (!mine.length) return;
    window.clearTimeout(this.previewTimers.get(groupId));
    this.previewTimers.set(
      groupId,
      window.setTimeout(() => {
        const g = this.groups.get(groupId);
        if (!g) return;
        for (const inv of mine) void this.signaling?.updateInvitePreview(inv.token, this.previewOf(g));
      }, 1500),
    );
  }

  lookupInvite(key: string): Promise<InviteLookup & { signedInvite?: SignedInvite }> {
    return lookupInvite(key);
  }

  /** Waits (briefly) for the signaling connection, e.g. right after the page opened. */
  private async waitOnline(timeoutMs = 10_000): Promise<boolean> {
    const until = Date.now() + timeoutMs;
    while (!this.signaling?.online) {
      if (Date.now() > until || this.net === 'replaced' || this.status !== 'ready') return false;
      await new Promise((r) => window.setTimeout(r, 200));
    }
    return true;
  }

  /** Joiner side: sign a join operation and ask the group (via the hub) to add us. */
  async joinGroup(key: string, info: InviteLookup & { signedInvite?: SignedInvite }): Promise<ConvId> {
    if (!(await this.waitOnline()) || !this.signaling) throw new Error("You're offline. Connect to the internet to join.");
    const id = `g:${info.groupId}`;
    if (this.isMember(info.groupId)) return id;
    if (!info.signedInvite) throw new Error('This invitation is incomplete.');
    const join = await this.makeEvent(id, 'op', { op: 'join', invite: info.signedInvite, pub: this.identity!.publicJwk });
    const res = await this.signaling.joinGroup(key, join as unknown as Record<string, unknown>, { ...this.profile });
    const existing = this.convs.get(id);
    this.saveConv({
      ...(existing ?? { id, type: 'group', groupId: info.groupId, pinned: false, muted: false, unread: 0, createdAt: Date.now() }),
      archived: false,
      lastTs: Date.now(),
      clearedBefore: existing?.clearedBefore,
      joining: { token: info.token, joinEventId: join.id, requestId: res.requestId, requestedAt: Date.now(), preview: info.preview, status: 'pending' },
    } as Conversation);
    this.store({ ...join, local: { receipts: {}, sent: false } });
    this.notify();
    return id;
  }

  /**
   * Re-sends join requests that are still pending (e.g. we were offline when a
   * member accepted). Any online member can then add us and send the group.
   */
  private async resendPendingJoins() {
    for (const c of this.convs.values()) {
      const j = c.joining;
      if (!j || j.status !== 'pending' || !c.groupId) continue;
      const ev = j.joinEventId ? this.byId.get(j.joinEventId) : undefined;
      if (!ev) continue;
      const { local: _local, ...join } = ev;
      try {
        await this.signaling!.joinGroup(j.token, join as unknown as Record<string, unknown>, { ...this.profile });
      } catch (err) {
        const code = (err as Error).message;
        if (code === 'REVOKED' || code === 'EXPIRED' || code === 'NOT_FOUND' || code === 'USED_UP') {
          this.saveConv({ ...c, joining: { ...j, status: 'rejected', reason: 'The invitation is no longer valid.' } });
          this.notify();
        }
      }
    }
  }

  private onInviteResult(groupId: string, accepted: boolean, by: UserId, reason?: string) {
    const id = `g:${groupId}`;
    const c = this.convs.get(id);
    if (!c?.joining) return;
    if (!accepted) {
      this.saveConv({ ...c, joining: { ...c.joining, status: 'rejected', reason } });
      this.toast(reason ?? 'Your request to join was declined.', 'error');
      return this.notify();
    }
    this.presence.set(by, true);
    this.signaling?.watch([by]);
    const s = this.sessions.get(by);
    if (s?.state === 'open') s.send({ t: 'sync', conv: id, vector: this.vector(id) });
    else this.maybeConnect(by);
    this.notify();
  }

  /** Member side: validate a join request routed by the hub and add the joiner. */
  private async onJoinRequest(req: JoinRequest) {
    const g = this.groups.get(req.groupId);
    if (!g || !g.members.has(this.me)) return;
    if (g.deleted) return void this.signaling?.joinHandled(req.groupId, req.requestId, false, 'This group was deleted.');
    if (g.members.size >= MAX_GROUP_MEMBERS && !g.members.has(req.joinerId)) {
      return void this.signaling?.joinHandled(req.groupId, req.requestId, false, 'This group is full.');
    }
    const ev = req.joinEvent as unknown as ChatEvent;
    if (!g.members.has(req.joinerId)) {
      const b = (ev?.body ?? {}) as Record<string, unknown>;
      if (ev?.author !== req.joinerId || ev.conv !== `g:${req.groupId}` || b.op !== 'join') {
        return void this.signaling?.joinHandled(req.groupId, req.requestId, false, 'Invalid request.');
      }
      const problem = await checkInvite(g, b.invite, Date.now());
      if (problem) return void this.signaling?.joinHandled(req.groupId, req.requestId, false, problem);
      if ((b.invite as SignedInvite).token !== req.token) return void this.signaling?.joinHandled(req.groupId, req.requestId, false, 'Invalid request.');
      await this.ingest(ev);
    }
    if (!this.groups.get(req.groupId)?.members.has(req.joinerId)) {
      return void this.signaling?.joinHandled(req.groupId, req.requestId, false, 'The request could not be verified.');
    }
    this.setProfile(req.joinerId, req.profile);
    // Share the join with everyone connected, then bring the newcomer up to date.
    const stored = this.byId.get(ev.id);
    if (stored) for (const p of this.participants(stored.conv)) if (p !== this.me && p !== req.joinerId) this.sendTo(p, { t: 'event', e: ev });
    void this.signaling?.joinHandled(req.groupId, req.requestId, true);
    this.presence.set(req.joinerId, true);
    if (!this.sendTo(req.joinerId, { t: 'group-hello', groupId: req.groupId })) this.pendingGroupHello(req.joinerId, req.groupId);
  }
}

export const engine = new ChatEngine();

export function isUserIdFormat(v: string) {
  return USER_ID_RE.test(v);
}

export { isPublicJwk };
