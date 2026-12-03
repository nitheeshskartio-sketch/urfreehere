/**
 * Site-wide switches and the announcement banner, changed from the admin console.
 * Kept in memory and, when MongoDB is configured, saved in `site_settings`.
 */
export interface Announcement {
  text: string;
  tone: 'info' | 'warning' | 'success';
  updatedAt: number;
}

export interface SiteSettings {
  /** New Humble accounts can be created. Existing accounts keep working. */
  signupsOpen: boolean;
  /** GIF and sticker search in Humble. */
  gifsEnabled: boolean;
  /** New voice calls can be started in chats. */
  micCreateEnabled: boolean;
  /** Messages are removed from every device 3 days after they're sent. Off: they're kept. */
  messageExpiry: boolean;
  /** How long after sending people can still "delete for everyone" (seconds). */
  deleteWindowSec: number;
  /** Festive decorations: 'auto' follows the calendar, 'off' hides them, or force one festival. */
  season: Season;
  announcement: Announcement | null;
}

/** Choices for the delete-for-everyone limit: 5 s, 1 min, 10 min, 1 h, 1 day. */
export const DELETE_WINDOWS = [5, 60, 600, 3600, 86400];

export const SEASONS = ['auto', 'off', 'christmas', 'newyear', 'onam', 'diwali'] as const;
export type Season = (typeof SEASONS)[number];

export const settings: SiteSettings = {
  signupsOpen: true,
  gifsEnabled: true,
  micCreateEnabled: true,
  messageExpiry: true,
  deleteWindowSec: 3600,
  season: 'auto',
  announcement: null,
};

/** Suspended Humble IDs (loaded from MongoDB at start). */
export const bannedIds = new Set<string>();

/** What every visitor may see: the banner and which features are switched on. */
export function publicSettings() {
  const { announcement, gifsEnabled, micCreateEnabled, signupsOpen, season, messageExpiry, deleteWindowSec } = settings;
  return { announcement, gifsEnabled, micCreateEnabled, signupsOpen, season, messageExpiry, deleteWindowSec };
}

export function applySettings(patch: Partial<SiteSettings>) {
  for (const k of ['signupsOpen', 'gifsEnabled', 'micCreateEnabled', 'messageExpiry'] as const) {
    if (typeof patch[k] === 'boolean') settings[k] = patch[k]!;
  }
  if (typeof patch.deleteWindowSec === 'number' && DELETE_WINDOWS.includes(patch.deleteWindowSec)) settings.deleteWindowSec = patch.deleteWindowSec;
  if (typeof patch.season === 'string' && (SEASONS as readonly string[]).includes(patch.season)) settings.season = patch.season;
  if (patch.announcement === null) settings.announcement = null;
  else if (patch.announcement && typeof patch.announcement.text === 'string') {
    const text = patch.announcement.text.trim().slice(0, 300);
    const tone = ['info', 'warning', 'success'].includes(patch.announcement.tone) ? patch.announcement.tone : 'info';
    settings.announcement = text ? { text, tone, updatedAt: Number(patch.announcement.updatedAt) || Date.now() } : null;
  }
}
