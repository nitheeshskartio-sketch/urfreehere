/**
 * Mailbox locking: a message for someone who's offline is locked for their
 * device only, then left on the server until they collect it.
 *
 *   ECDH P-256 (a fresh key per message, with the recipient's mailbox key)
 *   → HKDF-SHA-256 → AES-256-GCM, with "from>to" as associated data.
 *
 * The mailbox key is separate from the signing key. With a login code it's
 * derived from the code (like the signing key), so a new device signed in
 * with the code opens mail sent before. Messages inside are still signed by
 * their author and checked on arrival, exactly like direct ones.
 *
 * Needs Web Crypto (HTTPS or localhost); on plain-HTTP dev pages the mailbox is off.
 */
import { hasSubtle, sha256 } from './cryptoCompat';
import { b64url, fromB64url } from './encoding';

const INFO = new TextEncoder().encode('humble-mailbox-v1');

const curve = () => import('@noble/curves/p256').then((m) => m.p256);

export interface BoxKey {
  priv: Uint8Array;
  /** Public key, uncompressed, base64url (what others lock messages with). */
  pub: string;
}

export const mailboxSupported = hasSubtle;

/** The mailbox key from a login code's seed (same on every device signed in with the code). */
export async function boxKeyFromSeed(seed: Uint8Array): Promise<BoxKey> {
  const p256 = await curve();
  const prefix = new TextEncoder().encode('humble-box-key-v1:');
  for (let counter = 0; counter < 100; counter++) {
    const input = new Uint8Array(prefix.length + seed.length + 1);
    input.set(prefix);
    input.set(seed, prefix.length);
    input[input.length - 1] = counter;
    const candidate = await sha256(input);
    if (p256.utils.isValidPrivateKey(candidate)) return { priv: candidate, pub: b64url(p256.getPublicKey(candidate, false)) };
  }
  throw new Error('Could not derive a mailbox key.');
}

/** A random mailbox key (accounts made before login codes). */
export async function randomBoxKey(): Promise<BoxKey> {
  const p256 = await curve();
  const priv = p256.utils.randomPrivateKey();
  return { priv, pub: b64url(p256.getPublicKey(priv, false)) };
}

export function isBoxKey(v: unknown): v is string {
  return typeof v === 'string' && /^B[A-Za-z0-9_-]{86}$/.test(v);
}

async function aesKey(shared: Uint8Array, salt: Uint8Array): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey('raw', shared as Uint8Array<ArrayBuffer>, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: salt as Uint8Array<ArrayBuffer>, info: INFO }, ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Locks `text` for the holder of `recipientPub`. `ad` ties it to sender and recipient. */
export async function seal(recipientPub: string, text: string, ad: string): Promise<string> {
  const p256 = await curve();
  const eph = p256.utils.randomPrivateKey();
  const ephPub = p256.getPublicKey(eph, false);
  const shared = p256.getSharedSecret(eph, fromB64url(recipientPub), true).slice(1); // x coordinate
  const key = await aesKey(shared, ephPub);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(ad) }, key, new TextEncoder().encode(text));
  return `v1.${b64url(ephPub)}.${b64url(iv)}.${b64url(ct)}`;
}

/** Opens mail locked for me. Throws if it wasn't for this key, or was changed. */
export async function open(box: BoxKey, env: string, ad: string): Promise<string> {
  const [v, ephB64, ivB64, ctB64] = env.split('.');
  if (v !== 'v1' || !ephB64 || !ivB64 || !ctB64) throw new Error('format');
  const p256 = await curve();
  const ephPub = fromB64url(ephB64);
  const shared = p256.getSharedSecret(box.priv, ephPub, true).slice(1);
  const key = await aesKey(shared, ephPub);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64url(ivB64), additionalData: new TextEncoder().encode(ad) }, key, fromB64url(ctB64));
  return new TextDecoder().decode(pt);
}
