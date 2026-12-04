/** Web links (http/https) in a message's text, in order, without trailing punctuation. */
export function linksIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const url = m[0].replace(/[.,!?)\]]+$/, '');
    if (url.length <= 2000 && !out.includes(url)) out.push(url);
  }
  return out;
}

/** "example.com" from a link (or the link itself if it can't be read). */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}
