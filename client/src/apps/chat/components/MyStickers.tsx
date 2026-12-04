import { ImagePlus, Images, LoaderCircle, Plus, Star, X } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Button } from '../../../ui/Button';
import { Modal } from '../../../ui/Modal';
import { useEngine } from '../hooks';

const OUT = 256; // sticker size in pixels
const VIEW = 240; // editor size on screen

/** A saved sticker's picture: a data URL, or a saved GIF sticker ("gif:{…}"). */
function stickerSrc(s: string): string {
  if (!s.startsWith('gif:')) return s;
  try {
    return String((JSON.parse(s.slice(4)) as { url: string }).url);
  } catch {
    return '';
  }
}

type Shelf = 'favs' | 'recent' | 'mine';

/** Most photos picked at once with "Add many". */
const BULK_MAX = 50;

/** Frames a photo as a sticker without the editor: centred, cropped to a square, rounded corners. */
async function autoSticker(file: File): Promise<string | null> {
  if (!file.type.startsWith('image/')) return null;
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const c = document.createElement('canvas');
    c.width = c.height = OUT;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    const k = Math.max(OUT / img.naturalWidth, OUT / img.naturalHeight);
    const w = img.naturalWidth * k;
    const h = img.naturalHeight * k;
    ctx.beginPath();
    ctx.roundRect(0, 0, OUT, OUT, 40);
    ctx.clip();
    ctx.drawImage(img, (OUT - w) / 2, (OUT - h) / 2, w, h);
    const webp = c.toDataURL('image/webp', 0.85);
    return webp.startsWith('data:image/webp') ? webp : c.toDataURL('image/png');
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A small round button on a sticker (favourite, remove). Shown on hover; always on touch screens. */
const chip = 'absolute size-5 place-items-center rounded-full shadow';

/** One sticker: tap to send; ⭐ to favourite; × to remove (My stickers only). */
function StickerTile({ s, onSend, removable }: { s: string; onSend: (s: string) => void; removable?: boolean }) {
  const e = useEngine();
  const fav = e.isStickerFav(s);
  return (
    <span className="group/st relative shrink-0">
      <button type="button" onClick={() => onSend(s)} className="block size-14 rounded-lg hover:bg-subtle" aria-label="Send this sticker">
        <img src={stickerSrc(s)} alt="" className="size-full object-contain p-0.5" draggable={false} referrerPolicy="no-referrer" />
      </button>
      <button
        type="button"
        onClick={() => void e.toggleStickerFav(s)}
        className={`${chip} -left-1 -top-1 ${fav ? 'grid bg-panel text-warning' : 'hidden bg-ink/70 text-white group-hover/st:grid [@media(hover:none)]:grid'}`}
        aria-label={fav ? 'Remove from favourites' : 'Add to favourites'}
        aria-pressed={fav}
        title={fav ? 'Remove from favourites' : 'Add to favourites'}
      >
        <Star className="size-3" fill={fav ? 'currentColor' : 'none'} />
      </button>
      {removable && (
        <button
          type="button"
          onClick={() => void e.removeMySticker(s)}
          className={`${chip} -right-1 -top-1 hidden bg-ink/70 text-white group-hover/st:grid [@media(hover:none)]:grid`}
          aria-label="Remove this sticker"
          title="Remove"
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}

/** The top of the Stickers tab: ⭐ Favourites, Recent and My stickers (make one, or add many photos at once). */
export function MyStickersRow({ onSend }: { onSend: (dataUrl: string) => void }) {
  const e = useEngine();
  const [making, setMaking] = useState(false);
  const [adding, setAdding] = useState<{ done: number; total: number } | null>(null);
  const bulk = useRef<HTMLInputElement>(null);
  const [shelf, setShelf] = useState<Shelf>(() => (e.stickerFavs.length ? 'favs' : e.stickerRecent.length ? 'recent' : 'mine'));

  const addMany = async (list: FileList | null) => {
    const files = [...(list ?? [])].filter((f) => f.type.startsWith('image/'));
    if (bulk.current) bulk.current.value = '';
    if (!files.length) return;
    if (files.length > BULK_MAX) e.toast(`Adding the first ${BULK_MAX} photos.`);
    const pick = files.slice(0, BULK_MAX);
    setAdding({ done: 0, total: pick.length });
    const urls: string[] = [];
    for (const f of pick) {
      const u = await autoSticker(f);
      if (u) urls.push(u);
      setAdding((a) => (a ? { ...a, done: a.done + 1 } : a));
    }
    const added = await e.saveMyStickers(urls.reverse());
    setAdding(null);
    setShelf('mine');
    e.toast(added ? `Added ${added} sticker${added === 1 ? '' : 's'}` : 'Those stickers are already in My stickers.', added ? 'success' : undefined);
  };

  const lists: Record<Shelf, string[]> = { favs: e.stickerFavs, recent: e.stickerRecent, mine: e.myStickers };
  const shown = lists[shelf];
  const tabs: [Shelf, string][] = [
    ['favs', `⭐ Favourites${e.stickerFavs.length ? ` ${e.stickerFavs.length}` : ''}`],
    ['recent', 'Recent'],
    ['mine', `Mine${e.myStickers.length ? ` ${e.myStickers.length}` : ''}`],
  ];
  const empty: Record<Shelf, string> = {
    favs: 'Tap ⭐ on any sticker to keep it here.',
    recent: 'Stickers you send show up here.',
    mine: 'Make a sticker from a photo, or add many at once.',
  };

  return (
    <div className="shrink-0 border-b border-line px-2.5 py-2">
      <div className="mb-1.5 flex items-center gap-1">
        {tabs.map(([t, label]) => (
          <button
            key={t}
            type="button"
            onClick={() => setShelf(t)}
            aria-pressed={shelf === t}
            className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold ${shelf === t ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-subtle hover:text-ink'}`}
          >
            {label}
          </button>
        ))}
        {shelf === 'recent' && e.stickerRecent.length > 0 && (
          <button type="button" onClick={() => e.clearRecentStickers()} className="ml-auto text-[11px] font-medium text-muted hover:text-ink">
            Clear
          </button>
        )}
      </div>
      <div className="flex max-h-[132px] flex-wrap gap-1.5 overflow-y-auto p-1">
        {shelf === 'mine' && (
          <>
            <button
              type="button"
              onClick={() => setMaking(true)}
              className="grid size-14 shrink-0 place-items-center rounded-lg border border-dashed border-line-strong text-muted hover:border-accent hover:text-accent"
              aria-label="Create a sticker from a photo"
              title="Create from a photo"
            >
              <Plus className="size-5" />
            </button>
            <button
              type="button"
              onClick={() => bulk.current?.click()}
              disabled={!!adding}
              className="flex size-14 shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg border border-dashed border-line-strong text-[10px] font-medium text-muted hover:border-accent hover:text-accent disabled:opacity-60"
              aria-label="Add many stickers from photos"
              title="Add many photos at once"
            >
              {adding ? (
                <>
                  <LoaderCircle className="size-4 animate-spin" />
                  {adding.done}/{adding.total}
                </>
              ) : (
                <>
                  <Images className="size-4" />
                  Add many
                </>
              )}
            </button>
            <input ref={bulk} type="file" accept="image/jpeg,image/png,image/webp" multiple className="sr-only" tabIndex={-1} onChange={(ev) => void addMany(ev.target.files)} />
          </>
        )}
        {shown.map((s) => (
          <StickerTile key={s.slice(-48)} s={s} onSend={onSend} removable={shelf === 'mine'} />
        ))}
        {!shown.length && shelf !== 'mine' && <p className="px-1 py-3 text-[12px] text-muted">{empty[shelf]}</p>}
        {!shown.length && shelf === 'mine' && <p className="self-center px-1 text-[12px] text-muted">{empty.mine}</p>}
      </div>
      {making && (
        <StickerMaker
          onClose={() => setMaking(false)}
          onDone={(url, send) => {
            setMaking(false);
            void e.saveMySticker(url);
            if (send) onSend(url);
          }}
        />
      )}
    </div>
  );
}

/** Pick a photo, drag and zoom to frame it, choose a shape. */
function StickerMaker({ onClose, onDone }: { onClose: () => void; onDone: (dataUrl: string, send: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [off, setOff] = useState({ x: 0, y: 0 });
  const [shape, setShape] = useState<'rounded' | 'circle'>('rounded');
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => () => void (urlRef.current && URL.revokeObjectURL(urlRef.current)), []);
  useEffect(() => {
    input.current?.click();
  }, []);

  const load = (file: File | undefined) => {
    if (!file || !file.type.startsWith('image/')) return;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    const url = URL.createObjectURL(file);
    urlRef.current = url;
    const i = new Image();
    i.onload = () => {
      setImg(i);
      setZoom(1);
      setOff({ x: 0, y: 0 });
    };
    i.src = url;
  };

  // Scale so the photo covers the square at zoom 1.
  const base = img ? Math.max(VIEW / img.naturalWidth, VIEW / img.naturalHeight) : 1;
  const w = img ? img.naturalWidth * base * zoom : 0;
  const h = img ? img.naturalHeight * base * zoom : 0;
  const clamp = (o: { x: number; y: number }) => ({
    x: Math.min(0, Math.max(VIEW - w, o.x)),
    y: Math.min(0, Math.max(VIEW - h, o.y)),
  });
  const pos = clamp({ x: off.x + (VIEW - w) / 2, y: off.y + (VIEW - h) / 2 });

  const down = (ev: PointerEvent<HTMLDivElement>) => {
    ev.currentTarget.setPointerCapture(ev.pointerId);
    drag.current = { x: ev.clientX, y: ev.clientY, ox: off.x, oy: off.y };
  };
  const move = (ev: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const next = { x: d.ox + ev.clientX - d.x, y: d.oy + ev.clientY - d.y };
    // Keep the offset inside what the clamp allows.
    const c = clamp({ x: next.x + (VIEW - w) / 2, y: next.y + (VIEW - h) / 2 });
    setOff({ x: c.x - (VIEW - w) / 2, y: c.y - (VIEW - h) / 2 });
  };

  const render = (): string | null => {
    if (!img) return null;
    const c = document.createElement('canvas');
    c.width = c.height = OUT;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    const k = OUT / VIEW;
    ctx.save();
    ctx.beginPath();
    if (shape === 'circle') ctx.arc(OUT / 2, OUT / 2, OUT / 2, 0, Math.PI * 2);
    else ctx.roundRect(0, 0, OUT, OUT, 40);
    ctx.clip();
    ctx.drawImage(img, pos.x * k, pos.y * k, w * k, h * k);
    ctx.restore();
    const webp = c.toDataURL('image/webp', 0.85);
    return webp.startsWith('data:image/webp') ? webp : c.toDataURL('image/png');
  };

  return (
    <Modal
      title="Create a sticker"
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="secondary" disabled={!img} onClick={() => (render() ? onDone(render()!, false) : undefined)}>
            Save
          </Button>
          <Button disabled={!img} onClick={() => (render() ? onDone(render()!, true) : undefined)}>
            Save and send
          </Button>
        </div>
      }
    >
      <div className="flex flex-col items-center gap-3 p-4 sm:p-5">
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" tabIndex={-1} onChange={(ev) => load(ev.target.files?.[0])} />
        {img ? (
          <>
            <div
              className={`relative cursor-grab touch-none overflow-hidden bg-[repeating-conic-gradient(rgb(var(--c-line))_0_25%,transparent_0_50%)] bg-[length:16px_16px] active:cursor-grabbing ${shape === 'circle' ? 'rounded-full' : 'rounded-[38px]'}`}
              style={{ width: VIEW, height: VIEW }}
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={() => (drag.current = null)}
              aria-label="Drag to move the photo"
            >
              <img src={img.src} alt="" draggable={false} className="pointer-events-none absolute max-w-none select-none" style={{ left: pos.x, top: pos.y, width: w, height: h }} />
            </div>
            <label className="flex w-full max-w-[260px] items-center gap-2 text-[12.5px] text-muted">
              Zoom
              <input type="range" min={1} max={4} step={0.05} value={zoom} onChange={(ev) => setZoom(Number(ev.target.value))} className="flex-1 accent-[rgb(var(--c-accent))]" />
            </label>
            <div className="flex gap-2">
              {(
                [
                  ['rounded', 'Rounded'],
                  ['circle', 'Round'],
                ] as const
              ).map(([s, label]) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setShape(s)}
                  aria-pressed={shape === s}
                  className={`rounded-full border px-3 py-1 text-[12.5px] font-medium ${shape === s ? 'border-accent bg-accent-soft text-accent' : 'border-line text-ink-soft'}`}
                >
                  {label}
                </button>
              ))}
              <button type="button" onClick={() => input.current?.click()} className="rounded-full border border-line px-3 py-1 text-[12.5px] font-medium text-ink-soft">
                Other photo
              </button>
            </div>
          </>
        ) : (
          <button
            type="button"
            onClick={() => input.current?.click()}
            className="grid size-60 place-items-center rounded-[38px] border-2 border-dashed border-line-strong text-muted hover:border-accent hover:text-accent"
          >
            <span className="flex flex-col items-center gap-2 text-sm">
              <ImagePlus className="size-7" />
              Choose a photo
            </span>
          </button>
        )}
        <p className="text-center text-[12px] text-muted">Saved on this device. Drag to frame it, zoom with the slider.</p>
      </div>
    </Modal>
  );
}
