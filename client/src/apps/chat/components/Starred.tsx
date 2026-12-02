import { Download, FileText, MapPin, Star } from 'lucide-react';
import { useEffect, useState } from 'react';
import { navigate } from '../../../lib/router';
import { Modal } from '../../../ui/Modal';
import { useEngine } from '../hooks';
import { fmtSecs, type StarredItem } from '../lib/engine';
import { mapsLink } from '../lib/geo';

/** Starred messages: copies kept on this device, even after the originals disappear. */
export function StarredDialog({ onClose }: { onClose: () => void }) {
  const e = useEngine();
  const list = e.starred;
  const go = (s: StarredItem) => {
    e.pendingJump = { conv: s.conv, id: s.id };
    navigate(`/chat/c/${encodeURIComponent(s.conv)}`);
    onClose();
  };
  return (
    <Modal title="Starred messages" onClose={onClose} wide>
      <div className="max-h-[70vh] space-y-2 overflow-y-auto p-3 sm:p-4">
        {!list.length && (
          <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted">
            <Star className="size-7" />
            Nothing starred yet. Star a message from its menu to keep it here, even after it disappears from the chat.
          </div>
        )}
        {list.map((s) => {
          const c = e.convs.get(s.conv);
          // Say where for groups; in a direct chat the sender says it all.
          const where = c?.type === 'group' ? e.convTitle(c) : null;
          const canJump = e.canJumpTo(s);
          return (
            <div key={s.id} className="rounded-lg border border-line p-3">
              <div className="mb-1.5 flex items-center gap-2 text-[12px] text-muted">
                <span className="truncate font-semibold text-ink-soft">{s.author === e.me ? 'You' : e.nameOf(s.author)}</span>
                {where && <span className="truncate">· in {where}</span>}
                <span className="ml-auto shrink-0">{new Date(s.ts).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span>
              </div>
              <StarredBody item={s} />
              <div className="mt-2 flex items-center justify-end gap-3 text-[12.5px]">
                {canJump ? (
                  <button type="button" onClick={() => go(s)} className="font-semibold text-accent hover:underline">
                    Go to message
                  </button>
                ) : (
                  <span className="text-muted">No longer in the chat</span>
                )}
                <button type="button" onClick={() => void e.unstar(s.id)} className="inline-flex items-center gap-1 font-medium text-muted hover:text-ink" aria-label="Unstar">
                  <Star className="size-3.5 fill-warning text-warning" />
                  Unstar
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

function StarredBody({ item }: { item: StarredItem }) {
  const e = useEngine();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let made: string | null = null;
    let alive = true;
    void e.starredFileUrl(item).then((u) => {
      made = u;
      if (alive) setUrl(u);
      else if (u) URL.revokeObjectURL(u);
    });
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [item, e]);

  if (item.text !== undefined) return <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{item.text}</p>;
  if (item.gif) return <img src={item.gif.url} alt={item.gif.sticker ? 'Sticker' : 'GIF'} referrerPolicy="no-referrer" className="max-h-40 max-w-[220px] rounded" />;
  if (item.location)
    return (
      <a href={mapsLink(item.location.lat, item.location.lng)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline">
        <MapPin className="size-4" />
        {item.location.label || `${item.location.lat.toFixed(5)}, ${item.location.lng.toFixed(5)}`}
      </a>
    );
  if (item.fileId) {
    if (item.missingFile) return <p className="text-sm text-muted">{item.name} (it hadn't downloaded when you starred it)</p>;
    if (item.kind === 'image')
      return (
        <div>
          {url ? <img src={url} alt={item.caption ?? 'Photo'} className={`max-h-56 max-w-full ${item.sticker ? 'size-28 object-contain' : 'rounded'}`} /> : <p className="text-sm text-muted">Photo</p>}
          {item.caption && <p className="mt-1 text-sm [overflow-wrap:anywhere]">{item.caption}</p>}
        </div>
      );
    if (item.voice)
      return (
        <div className="flex items-center gap-2">
          {url ? <audio src={url} controls preload="metadata" className="h-9 max-w-full" /> : <span className="text-sm text-muted">Voice message</span>}
          {typeof item.duration === 'number' && <span className="text-[12px] text-muted">{fmtSecs(item.duration)}</span>}
        </div>
      );
    return (
      <div className="flex items-center gap-2 text-sm">
        <FileText className="size-4 text-accent" />
        <span className="min-w-0 truncate">{item.name}</span>
        {url && (
          <a href={url} download={item.name} className="ml-auto rounded p-1 text-muted hover:text-ink" aria-label={`Download ${item.name}`}>
            <Download className="size-4" />
          </a>
        )}
      </div>
    );
  }
  return null;
}
