/**
 * The official "Humble" chat: short posts from the site admin, kept until
 * removed (up to 50), with emoji reactions from members. Saved in MongoDB
 * site settings when configured, otherwise in memory.
 */
import { randomBytes } from 'node:crypto';
import type { AccountStore } from './chat/accounts.js';

export interface NewsPost {
  id: string;
  text: string;
  at: number;
  /** emoji -> user IDs who reacted with it (one reaction per person). */
  reactions: Record<string, string[]>;
}

let posts: NewsPost[] = [];
let store: AccountStore | null = null;
let ready: Promise<void> = Promise.resolve();

export function initNews(accounts: Promise<AccountStore> | null) {
  ready = (async () => {
    store = (await accounts?.catch(() => null)) ?? null;
    const saved = await store?.loadSetting<NewsPost[]>('news').catch(() => null);
    if (Array.isArray(saved)) posts = saved;
  })();
}

const save = () => void store?.saveSetting('news', posts).catch(() => {});

export async function listNews(): Promise<NewsPost[]> {
  await ready;
  return posts;
}

export async function addNews(text: string): Promise<NewsPost | null> {
  await ready;
  const t = text.trim().slice(0, 2000);
  if (!t) return null;
  const post: NewsPost = { id: randomBytes(8).toString('base64url'), text: t, at: Date.now(), reactions: {} };
  posts = [...posts, post].slice(-50);
  save();
  return post;
}

export async function removeNews(id: string): Promise<boolean> {
  await ready;
  const before = posts.length;
  posts = posts.filter((p) => p.id !== id);
  if (posts.length === before) return false;
  save();
  return true;
}

/** One reaction per person per post; null removes theirs. Only a single emoji (16 chars max). */
export async function reactNews(id: string, userId: string, emoji: string | null): Promise<boolean> {
  await ready;
  const post = posts.find((p) => p.id === id);
  if (!post) return false;
  if (emoji !== null && (emoji.length > 16 || !/\p{Extended_Pictographic}/u.test(emoji) || /[\p{L}\p{N}<>\s]/u.test(emoji))) return false;
  for (const [k, list] of Object.entries(post.reactions)) {
    post.reactions[k] = list.filter((u) => u !== userId);
    if (!post.reactions[k].length) delete post.reactions[k];
  }
  if (emoji) post.reactions[emoji] = [...(post.reactions[emoji] ?? []), userId];
  save();
  return true;
}
