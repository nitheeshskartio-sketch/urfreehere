import { Link2, X } from 'lucide-react';
import { useEngine } from '../hooks';
import { hostOf, linksIn } from '../lib/links';
import type { LinkPreview } from '../lib/types';

/** A link's preview: picture, site, title and description. Opens the link. */
export function LinkCard({ p, onRemove }: { p: LinkPreview; onRemove?: () => void }) {
  const card = (
    <span className="flex min-w-0 overflow-hidden rounded-md border border-line bg-panel/70 text-left">
      {p.image && <img src={p.image} alt="" className="h-auto w-20 shrink-0 object-cover sm:w-24" draggable={false} />}
      <span className="min-w-0 flex-1 px-2.5 py-1.5">
        {p.site && <span className="block truncate text-[11.5px] font-medium uppercase tracking-wide text-muted">{p.site}</span>}
        <span className="line-clamp-2 text-[13.5px] font-semibold text-ink [overflow-wrap:anywhere]">{p.title}</span>
        {p.description && <span className="mt-0.5 line-clamp-2 text-[12.5px] text-ink-soft [overflow-wrap:anywhere]">{p.description}</span>}
      </span>
    </span>
  );
  if (onRemove)
    return (
      <div className="relative">
        {card}
        <button type="button" onClick={onRemove} className="absolute right-1 top-1 rounded-full bg-ink/60 p-0.5 text-white hover:bg-ink/80" aria-label="Remove link preview">
          <X className="size-3.5" />
        </button>
      </div>
    );
  return (
    <a href={p.url} target="_blank" rel="noopener noreferrer nofollow" className="mt-1.5 block w-[min(340px,70vw)] max-w-full hover:opacity-90">
      {card}
    </a>
  );
}

/** A preview for the first link in a message that came without one (loaded by this device). */
export function AutoLinkCard({ text }: { text: string }) {
  const e = useEngine();
  const url = linksIn(text)[0];
  const p = url ? e.previewFor(url) : null;
  return p ? <LinkCard p={{ ...p, url }} /> : null;
}

/** A row in the Links list: small picture, title and site; opens the link. */
export function LinkRow({ url, preview, meta }: { url: string; preview?: LinkPreview; meta: string }) {
  const e = useEngine();
  const p = preview ?? e.previewFor(url) ?? undefined;
  return (
    <li>
      <a href={url} target="_blank" rel="noopener noreferrer nofollow" className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-surface">
        {p?.image ? (
          <img src={p.image} alt="" className="size-11 shrink-0 rounded-md object-cover" draggable={false} />
        ) : (
          <span className="grid size-11 shrink-0 place-items-center rounded-md bg-accent-soft text-accent">
            <Link2 className="size-5" />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{p?.title || hostOf(url)}</span>
          <span className="block truncate text-[12px] text-accent">{url.replace(/^https?:\/\//, '')}</span>
          <span className="block truncate text-[11.5px] text-muted">{meta}</span>
        </span>
      </a>
    </li>
  );
}
