/**
 * Mailbox: encrypted messages waiting for someone who was offline.
 *
 * The sender's app locks each message for one recipient's device (ECDH P-256 +
 * AES-GCM, done in the browser), so the server only ever holds ciphertext:
 * it can see who it's from and to, when, and how big, never what it says.
 * The recipient's app collects its mail when it connects and confirms it;
 * then it's deleted. Anything not collected is deleted after 3 days.
 *
 * MongoDB when configured (a TTL index removes expired mail); otherwise kept
 * in memory until the server restarts (development).
 */
import { randomBytes } from 'node:crypto';
import type { Collection } from 'mongodb';
import type { AccountStore } from './accounts.js';
import { WindowLimiter } from '../rateLimit.js';

export interface MailDoc {
  _id: string;
  to: string;
  from: string;
  env: string; // the locked message, as text
  size: number;
  at: Date;
  expireAt: Date;
}

export interface Mail {
  id: string;
  from: string;
  env: string;
  at: number;
}

const LIFETIME_MS = 3 * 24 * 60 * 60 * 1000;
export const MAX_ENVELOPE = 96 * 1024; // one message (photos and files stay direct; their message carries a small preview)
const MAX_PER_RECIPIENT = 3000;
const MAX_BYTES_PER_RECIPIENT = 30 * 1024 * 1024;

export class Mailbox {
  private col: Collection<MailDoc> | null = null;
  private memory = new Map<string, MailDoc>();
  private ready: Promise<void>;
  /** Per sender: messages put in the mailbox per hour. */
  private senderLimiter: WindowLimiter;

  constructor(accounts: Promise<AccountStore> | null, production: boolean) {
    this.senderLimiter = new WindowLimiter(production ? 2000 : 20_000, 60 * 60 * 1000);
    this.ready = this.init(accounts).catch((err: Error) => console.error('[mailbox] setup failed:', err.message));
    setInterval(() => {
      this.senderLimiter.sweep();
      const now = Date.now();
      for (const [id, d] of this.memory) if (d.expireAt.getTime() < now) this.memory.delete(id);
    }, 10 * 60 * 1000).unref();
  }

  private async init(accounts: Promise<AccountStore> | null) {
    const store = await accounts?.catch(() => null);
    if (!store) return;
    const col = store.mailboxCollection<MailDoc>();
    await col.createIndex({ expireAt: 1 }, { expireAfterSeconds: 0 }).catch(() => {});
    await col.createIndex({ to: 1, at: 1 }).catch(() => {});
    this.col = col;
  }

  /** Stores a locked message for `to`. Returns its id, or an error code. */
  async put(from: string, to: string, env: string): Promise<{ id: string } | { error: string }> {
    await this.ready;
    if (env.length > MAX_ENVELOPE) return { error: 'TOO_BIG' };
    if (!this.senderLimiter.take(from)) return { error: 'RATE_LIMITED' };
    // Keep one person's mailbox from being filled up.
    const queued = this.col ? await this.col.countDocuments({ to }).catch(() => 0) : [...this.memory.values()].filter((d) => d.to === to).length;
    if (queued >= MAX_PER_RECIPIENT) return { error: 'MAILBOX_FULL' };
    if (!this.col) {
      const bytes = [...this.memory.values()].filter((d) => d.to === to).reduce((n, d) => n + d.size, 0);
      if (bytes + env.length > MAX_BYTES_PER_RECIPIENT) return { error: 'MAILBOX_FULL' };
    }
    const now = new Date();
    const doc: MailDoc = { _id: randomBytes(12).toString('base64url'), to, from, env, size: env.length, at: now, expireAt: new Date(now.getTime() + LIFETIME_MS) };
    if (this.col) await this.col.insertOne(doc);
    else this.memory.set(doc._id, doc);
    return { id: doc._id };
  }

  /** Mail waiting for `to`, oldest first. */
  async fetch(to: string, limit = 300): Promise<Mail[]> {
    await this.ready;
    const now = Date.now();
    const docs = this.col
      ? await this.col.find({ to, expireAt: { $gt: new Date() } }).sort({ at: 1 }).limit(limit).toArray()
      : [...this.memory.values()].filter((d) => d.to === to && d.expireAt.getTime() > now).sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, limit);
    return docs.map((d) => ({ id: d._id, from: d.from, env: d.env, at: d.at.getTime() }));
  }

  /** The recipient has it: delete. Only their own mail. */
  async ack(to: string, ids: string[]) {
    await this.ready;
    const list = ids.filter((id) => typeof id === 'string' && id.length <= 32).slice(0, 500);
    if (!list.length) return;
    if (this.col) await this.col.deleteMany({ _id: { $in: list }, to });
    else for (const id of list) if (this.memory.get(id)?.to === to) this.memory.delete(id);
  }

  /** Account removed: its mail goes too. */
  async forgetUser(userId: string) {
    await this.ready;
    if (this.col) await this.col.deleteMany({ to: userId }).catch(() => {});
    for (const [id, d] of this.memory) if (d.to === userId) this.memory.delete(id);
  }
}
