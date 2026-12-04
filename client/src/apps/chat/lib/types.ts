export type UserId = string;
export type ConvId = string;

export interface PublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

import type { AvatarRef } from '../../../ui/avatar/avatars';
export type { AvatarRef };

export interface Profile {
  name: string;
  status: string;
  avatar: AvatarRef;
  /** "MM-DD" (no year). Contacts see 🎂 and confetti on the day. */
  birthday?: string | null;
  /** Key others lock mailbox messages with (P-256 public key, base64url). */
  boxKey?: string | null;
  updatedAt: number;
}

export type ContactState = 'contact' | 'request' | 'blocked';

export interface Contact {
  userId: UserId;
  pub?: PublicJwk;
  profile?: Profile;
  state: ContactState;
  addedAt: number;
}

export interface JoiningInfo {
  token: string;
  /** My signed join operation, re-sent until a member adds me. */
  joinEventId?: string;
  requestId?: string;
  requestedAt: number;
  preview: { name: string; description: string; image: string | null; memberCount: number };
  status: 'pending' | 'rejected';
  reason?: string;
}

export interface Conversation {
  id: ConvId;
  type: 'dm' | 'group';
  peerId?: UserId;
  groupId?: string;
  pinned: boolean;
  muted: boolean;
  archived: boolean;
  unread: number;
  lastTs: number;
  createdAt: number;
  /** Messages at or before this time were cleared locally ("Delete chat history"). */
  clearedBefore?: number;
  /** "Delete chat": hidden from the list until a new message arrives. */
  hidden?: boolean;
  joining?: JoiningInfo;
  /** Muted until this time, then unmuted automatically (only while `muted`). */
  mutedUntil?: number;
  /** Needs the chat-lock PIN (or fingerprint / face) to open. */
  locked?: boolean;
  /** An unread message in this group @mentions me (cleared when read). */
  mentioned?: boolean;
  /** "Mark as unread": shown bold until opened. */
  markedUnread?: boolean;
  /** Group members whose messages don't notify me. */
  mutedMembers?: UserId[];
  /** Chat background picked for this conversation (this device only). */
  background?: string;
}

/**
 * skip: stands in for a message that was never delivered and was purged (keeps the sequence gap-free).
 * edit: new text for one of the author's own text messages (latest wins).
 * voice: a voice call started in this chat (body: the call's room code).
 * poll: a question with 2–12 options (groups); poll-vote: my current choices on a poll (latest wins).
 * hug / slap / knock: full-screen gestures. spotlight: a message shown at the top of the chat for a while. meter: like/dislike totals. promise / promise-reply: a promise request and its Yes / No / cancel answer.
 */
export type EventKind = 'text' | 'image' | 'file' | 'location' | 'gif' | 'op' | 'react' | 'delete' | 'mood' | 'skip' | 'hug' | 'slap' | 'promise' | 'promise-reply' | 'meter' | 'voice' | 'edit' | 'knock' | 'spotlight' | 'pet' | 'pet-act' | 'poll' | 'poll-vote';

/** Full-screen gestures between two people. */
export type Gesture = 'hug' | 'slap' | 'knock';

/** Like / dislike totals one person gave the other (running totals, latest wins). */
export interface Meter {
  likes: number;
  dislikes: number;
}

export type PromiseAnswer = 'yes' | 'no' | 'cancel';
export interface PromiseStatus {
  status: 'pending' | 'yes' | 'no' | 'cancel';
  by?: UserId;
  ts?: number;
}

/**
 * Emoji each person sets for a direct chat. The other person sees it on your
 * profile picture. Any single emoji is accepted; these are offered first.
 */
export const MOODS = ['😍', '❤️', '🥰', '😊', '🤩', '🥺', '🤝', '😂', '😎', '🤗', '😐', '😴', '😔', '😢', '😡', '💔', '🥶', '🔥', '🙏', '🤔'];

/** Message reactions: one per person per message. */
export type QuickReaction = 'like' | 'dislike' | 'love' | 'broken' | 'slap';
/** One of the quick reactions, or any single emoji (from the "+" picker). */
export type Reaction = QuickReaction | (string & {});
export const REACTIONS: { id: QuickReaction; emoji: string; label: string }[] = [
  { id: 'like', emoji: '👍', label: 'Like' },
  { id: 'dislike', emoji: '👎', label: 'Dislike' },
  { id: 'love', emoji: '❤️', label: 'Love' },
  { id: 'broken', emoji: '💔', label: 'Broken heart' },
  { id: 'slap', emoji: '🖐️', label: 'Slap' },
];

export interface ChatEvent {
  v: 1;
  id: string;
  conv: ConvId;
  author: UserId;
  /** Per author, per conversation, starting at 1. Used for gap-free sync. */
  seq: number;
  ts: number;
  kind: EventKind;
  body: Record<string, unknown>;
  replyTo: string | null;
  sig: string;
}

export type ReceiptStatus = 'delivered' | 'read';

export interface StoredEvent extends ChatEvent {
  local: {
    receipts: Record<UserId, ReceiptStatus>;
    deleted?: boolean;
    /** Deleted for everyone by its author (shows "This message was deleted"). */
    revoked?: boolean;
    /** A view-once message that was opened (receiver) or opened by everyone (sender): content removed. */
    opened?: boolean;
    /** Left (locked) in these people's mailboxes because they weren't connected. */
    mailed?: UserId[];
    /** Handed to at least one peer's data channel. */
    sent?: boolean;
    /** A received hug whose animation has been shown. */
    played?: boolean;
    /** Older than the 3-day limit: content removed, kept only so the sequence stays gap-free. */
    expired?: boolean;
  };
}

export interface TextBody {
  text: string;
}

export interface FileBody {
  fileId: string;
  name: string;
  size: number;
  type: string;
  sha256: string;
  width?: number;
  height?: number;
  /** Tiny inline preview for images (data URL), shown before the full image arrives. */
  thumb?: string;
  caption?: string;
  /** A video (played in the app). */
  video?: boolean;
  /** Video: a frame shown before it plays (data URL, up to 360 px). */
  poster?: string;
  /** Video or voice length in seconds. */
  duration?: number;
}

export interface LocationBody {
  lat: number;
  lng: number;
  accuracy?: number;
  label?: string;
  current?: boolean;
}

/** A GIF or sticker from GIPHY; the media loads from GIPHY's servers. */
export interface GifBody {
  id: string;
  url: string;
  width: number;
  height: number;
  title?: string;
  sticker?: boolean;
}

/** How a message is sent: normally, masked until clicked, or viewable only once. */
export type SendMode = 'normal' | 'secret' | 'once';

export interface Settings {
  enterToSend: boolean;
  /** Desktop notifications for new messages (needs browser permission). */
  desktopNotifications: boolean;
  /** Show the message text in notifications. */
  notificationPreview: boolean;
  /** Play a short sound for new messages. */
  notificationSound: boolean;
  /** Message text size. */
  textSize: 'xxxs' | 'xxs' | 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  /** Space between and inside messages. */
  density: 'comfortable' | 'compact';
  /** Clock style for message times. */
  clock: 'auto' | '12h' | '24h';
  /** Blur the app behind a lock after 20 seconds without activity. */
  idleLock: boolean;
  /** Festive decorations (Christmas, New Year, Onam, Diwali) when it's the season. */
  seasonal: boolean;
  /** Link previews for links I send (the server fetches the page). Off unless turned on. */
  linkPreviews?: boolean;
  /** My 5 quick reactions (emoji); default 👍 👎 ❤️ 💔 🖐️. */
  quickReactions?: string[];
  /** Chat lock: PIN (salted PBKDF2 hash) and, optionally, a fingerprint / face passkey on this device. */
  chatLock?: ChatLockConfig | null;
  /** Ask for the PIN every time Humble opens (and when coming back to it). */
  appLock?: boolean;
}

export interface ChatLockConfig {
  salt: string;
  hash: string;
  /** WebAuthn credential ID (base64url) for unlocking with fingerprint / face. */
  credId?: string;
  /** When this PIN was set (an admin reset removes PINs set before it). */
  setAt?: number;
}

/** A link's title, description, site and small picture, attached by the sender. */
export interface LinkPreview {
  url: string;
  title: string;
  description?: string;
  site?: string;
  image?: string;
}

/** A message shown at the top of a chat until `until`. */
export interface Spotlight {
  target: string;
  until: number;
  author: UserId;
  ts: number;
}

export type FileTransferState =
  | { status: 'missing' }
  | { status: 'downloading'; received: number; total: number }
  | { status: 'done' }
  | { status: 'failed'; reason: string }
  | { status: 'cancelled' };

/** "unreachable": online, but repeated attempts to connect failed (usually a strict network with no TURN relay). */
export type PeerStatus = 'offline' | 'online' | 'connecting' | 'connected' | 'unreachable';
