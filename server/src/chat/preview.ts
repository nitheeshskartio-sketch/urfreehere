/**
 * Link previews (opt-in, asked for by the sender's app only): fetches a public
 * web page and returns its title, description, site name and a small picture.
 *
 * Guarded against being used to reach private networks (SSRF): only http(s)
 * on ports 80/443, every address is checked when the connection is made (so a
 * name can't switch to a private IP between the check and the request), at
 * most 3 redirects, 5 s and 512 KB for the page, 400 KB for the picture.
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export interface LinkPreview {
  url: string;
  title: string;
  description?: string;
  site?: string;
  image?: string; // data URL
}

const PAGE_LIMIT = 512 * 1024;
const IMAGE_LIMIT = 400 * 1024;
const TIMEOUT_MS = 5000;

function privateV4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** Loopback, private, link-local, multicast, reserved and similar addresses. */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return privateV4(ip);
  if (!net.isIPv6(ip)) return true;
  const v = ip.toLowerCase();
  if (v === '::' || v === '::1') return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (mapped) return privateV4(mapped[1]);
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v) || v.startsWith('64:ff9b:') || v.startsWith('2001:db8');
}

/** DNS lookup that refuses private addresses, used for every connection we make. */
const safeLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 4);
    const list = (addresses as unknown as dns.LookupAddress[]).filter((a) => !isPrivateAddress(a.address));
    if (!list.length) return callback(Object.assign(new Error('blocked address'), { code: 'EBLOCKED' }), '', 4);
    if ((options as dns.LookupOptions).all) return (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    callback(null, list[0].address, list[0].family);
  });
};

function get(url: URL, limit: number, accept: string, redirects = 3, partialOk = accept.startsWith('text')): Promise<{ body: Buffer; type: string; url: URL }> {
  return new Promise((resolve, reject) => {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return reject(new Error('protocol'));
    if (url.port && url.port !== '80' && url.port !== '443') return reject(new Error('port'));
    if (url.username || url.password) return reject(new Error('credentials'));
    if (net.isIP(url.hostname.replace(/^\[|\]$/g, '')) && isPrivateAddress(url.hostname.replace(/^\[|\]$/g, ''))) return reject(new Error('blocked'));
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.get(
      url,
      {
        lookup: safeLookup,
        timeout: TIMEOUT_MS,
        headers: { 'user-agent': 'HumbleLinkPreview/1.0 (+link preview)', accept, 'accept-language': 'en' },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects <= 0) return reject(new Error('redirects'));
          let next: URL;
          try {
            next = new URL(res.headers.location, url);
          } catch {
            return reject(new Error('redirect'));
          }
          return get(next, limit, accept, redirects - 1, partialOk).then(resolve, reject);
        }
        if (status !== 200) {
          res.resume();
          return reject(new Error(`status ${status}`));
        }
        const type = String(res.headers['content-type'] ?? '').toLowerCase();
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > limit) {
            req.destroy();
            // A page's head is enough; a picture that's too big is skipped.
            if (partialOk) resolve({ body: Buffer.concat(chunks), type, url });
            else reject(new Error('too big'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => resolve({ body: Buffer.concat(chunks), type, url }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

const decode = (s: string) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n) % 0x110000))
    .replace(/\s+/g, ' ')
    .trim();

function meta(html: string, keys: string[]): string | undefined {
  for (const k of keys) {
    const re = new RegExp(`<meta[^>]+(?:property|name)=["']${k}["'][^>]*>`, 'i');
    const tag = re.exec(html)?.[0];
    const content = tag && /content=["']([^"']*)["']/i.exec(tag)?.[1];
    if (content?.trim()) return decode(content);
  }
  return undefined;
}

export async function fetchPreview(raw: string): Promise<LinkPreview | null> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const page = await get(url, PAGE_LIMIT, 'text/html,application/xhtml+xml');
  if (!page.type.includes('html')) return null;
  const html = page.body.toString('utf8').slice(0, PAGE_LIMIT);
  const title = meta(html, ['og:title', 'twitter:title']) ?? (/<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ? decode(/<title[^>]*>([^<]*)<\/title>/i.exec(html)![1]) : '');
  if (!title) return null;
  const out: LinkPreview = {
    url: page.url.toString().slice(0, 2000),
    title: title.slice(0, 200),
    description: meta(html, ['og:description', 'twitter:description', 'description'])?.slice(0, 300),
    site: (meta(html, ['og:site_name']) ?? page.url.hostname.replace(/^www\./, '')).slice(0, 80),
  };
  const imageUrl = meta(html, ['og:image', 'og:image:url', 'twitter:image']);
  if (imageUrl) {
    try {
      const img = await get(new URL(imageUrl, page.url), IMAGE_LIMIT, 'image/*');
      const type = img.type.split(';')[0].trim();
      if (/^image\/(jpeg|png|webp|gif)$/.test(type) && img.body.length && img.body.length <= IMAGE_LIMIT) {
        out.image = `data:${type};base64,${img.body.toString('base64')}`;
      }
    } catch {
      /* no picture */
    }
  }
  return out;
}
