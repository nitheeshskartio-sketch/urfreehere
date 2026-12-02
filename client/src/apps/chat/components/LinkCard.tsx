import { X } from 'lucide-react';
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
