import { drawScaled, toDataUrl } from '../../../ui/avatar/image';

export { makeAvatarImage } from '../../../ui/avatar/image';
/** File types Humble sends and accepts. Anything else is refused on both sides. */
export const IMAGE_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

export const DOCUMENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  csv: 'text/csv',
  md: 'text/markdown',
  rtf: 'application/rtf',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  zip: 'application/zip',
};

/** Videos: played in the app (sent with photos from the Photos option). */
export const VIDEO_TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
};

/** Voice messages (recorded in the app; Safari records MP4/AAC). */
export const AUDIO_TYPES: Record<string, string> = {
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp3: 'audio/mpeg',
};

export const MAX_IMAGE_SIZE = 25 * 1024 * 1024;
export const MAX_FILE_SIZE = 100 * 1024 * 1024;
/** Received files up to this size download automatically. */
export const AUTO_DOWNLOAD_LIMIT = 25 * 1024 * 1024;

export const DOCUMENT_ACCEPT = Object.keys(DOCUMENT_TYPES).map((e) => `.${e}`).join(',');
export const IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp';
/** The Photos option: photos and videos together. */
export const MEDIA_ACCEPT = `${IMAGE_ACCEPT},video/mp4,video/webm,video/quicktime,.mp4,.m4v,.webm,.mov`;

export function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export type FileClass = 'image' | 'video' | 'document';

/** Classifies a file by extension; null when the type isn't supported. */
export function classify(name: string): FileClass | null {
  const ext = extOf(name);
  if (ext in IMAGE_TYPES) return 'image';
  if (ext in VIDEO_TYPES) return 'video';
  if (ext in DOCUMENT_TYPES || ext in AUDIO_TYPES) return 'document';
  return null;
}

/** MIME type we trust, derived from the extension (never from the sender). */
export function mimeFor(name: string): string {
  const ext = extOf(name);
  return IMAGE_TYPES[ext] ?? VIDEO_TYPES[ext] ?? DOCUMENT_TYPES[ext] ?? AUDIO_TYPES[ext] ?? 'application/octet-stream';
}

export function validateOutgoing(file: File, as: FileClass): string | null {
  const cls = classify(file.name);
  // "image" here means the Photos option, which takes photos and videos.
  if (!cls || (as !== 'document' && cls === 'document')) {
    return as !== 'document'
      ? `${file.name}: only photos (JPG, PNG, WebP) and videos (MP4, WebM, MOV) can be sent here.`
      : `${file.name}: this file type isn't supported.`;
  }
  const limit = cls === 'image' ? MAX_IMAGE_SIZE : MAX_FILE_SIZE;
  if (file.size > limit) return `${file.name} is larger than the ${Math.round(limit / 1024 / 1024)} MB limit.`;
  if (file.size === 0) return `${file.name} is empty.`;
  return null;
}

/** Makes a received name safe to display and save. */
export function sanitizeName(name: unknown): string {
  if (typeof name !== 'string') return 'file';
  const cleaned = name
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 180);
  return cleaned || 'file';
}

/** Confirms an image's bytes really are JPEG, PNG or WebP. */
export async function isRealImage(blob: Blob): Promise<boolean> {
  const b = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const jpeg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  const png = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  const webp = b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
  return jpeg || png || webp;
}

/** Confirms a video's bytes really are MP4 / MOV (an "ftyp" box) or WebM (EBML header). */
export async function isRealVideo(blob: Blob): Promise<boolean> {
  const b = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const ftyp = b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70;
  const ebml = b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
  return ftyp || ebml;
}

/**
 * A video's size, length, a poster frame (up to 360 px, shown before it plays)
 * and a tiny blurred preview. Gives up quietly after 8 seconds (some formats
 * can't be decoded by this browser; the video is still sent).
 */
export function videoInfo(file: Blob): Promise<{ width?: number; height?: number; duration?: number; poster?: string; thumb?: string }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    let done = false;
    const finish = (r: { width?: number; height?: number; duration?: number; poster?: string; thumb?: string }) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      URL.revokeObjectURL(url);
      v.removeAttribute('src');
      v.load();
      resolve(r);
    };
    const timer = window.setTimeout(() => finish({}), 8000);
    v.onerror = () => finish({});
    v.onloadedmetadata = () => {
      v.currentTime = Math.min(0.5, (v.duration || 1) / 3);
    };
    v.onseeked = () => {
      const w = v.videoWidth;
      const h = v.videoHeight;
      const duration = Number.isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : undefined;
      if (!w || !h) return finish({ duration });
      const frame = (max: number, q: number) => {
        const k = Math.min(1, max / Math.max(w, h));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w * k));
        c.height = Math.max(1, Math.round(h * k));
        c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
        return c.toDataURL('image/jpeg', q);
      };
      let poster = frame(360, 0.7);
      if (poster.length > 60_000) poster = frame(240, 0.6);
      finish({ width: w, height: h, duration, thumb: frame(24, 0.6), ...(poster.length <= 60_000 ? { poster } : {}) });
    };
    v.src = url;
  });
}

/** Dimensions and a tiny blurred preview shown while the full image transfers. */
export async function imageInfo(file: Blob): Promise<{ width: number; height: number; thumb: string }> {
  const { canvas, width, height } = await drawScaled(file, 24, false);
  return { width, height, thumb: toDataUrl(canvas, 0.6) };
}
