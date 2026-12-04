import { Ban, Film, Play, Check, CheckCheck, CheckSquare, MessageCircle, Smile, SmilePlus, Star, CircleAlert, Copy, Eye, EyeOff, EllipsisVertical, Flame, Forward, Download, ExternalLink, FileText, ImageOff, LoaderCircle, MapPin, Pencil, Reply, RotateCcw, Sparkles, Trash2, Undo2, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { formatBytes } from '../../../lib/format';
import { GestureCard, PromiseCard } from './Promise';
import { PollCard } from './Poll';
import { VoiceNote } from './Voice';
import { AutoLinkCard, LinkCard } from './LinkCard';
import { ReactionPicker } from './ReactionPicker';
import { VoiceCard } from './VoiceCall';
import { useEngine, useFileUrl } from '../hooks';
import type { ViewOnceSnapshot } from '../lib/engine';
import { formatCoord, mapsLink } from '../lib/geo';
import { isEmojiOnly, linkify } from '../lib/linkify';
import { extOf, sanitizeName } from '../lib/media';
import { clockTime } from '../lib/time';
import { REACTIONS, type FileBody, type GifBody, type LinkPreview, type LocationBody, type Reaction, type StoredEvent } from '../lib/types';
import { Avatar } from '../../../ui/avatar/Avatar';
import { Menu } from '../../../ui/Menu';
import { useContextMenu } from '../../../ui/ContextMenu';
import { navigate } from '../../../lib/router';
import { Modal } from '../../../ui/Modal';
import { Ticks } from './Ticks';

export function Message({
  event,
  showSender,
  isGroup: _isGroup,
  onReply,
  onOpenImage,
  onJump,
  actions,
  selecting = false,
  selected = false,
  term = '',
  album,
  replyIds = [],
}: {
  /** Messages that reply to this one (oldest first), for "2 replies". */
  replyIds?: string[];
  /** Photos sent together: shown as one grid (this event is the first). */
  album?: StoredEvent[];
  /** "Search in chat" text to highlight. */
  term?: string;
  event: StoredEvent;
  showSender: boolean;
  isGroup: boolean;
  onReply: (e: StoredEvent) => void;
  onOpenImage: (fileId: string) => void;
  onJump: (id: string) => void;
  /** Select (multi-select), forward and spotlight, handled by the chat. */
  actions?: MessageActions;
  /** Multi-select is on: tapping the message selects it. */
  selecting?: boolean;
  selected?: boolean;
}) {
  const e = useEngine();
  const mine = event.author === e.me;
  const body = event.body as Record<string, unknown>;
  const text = event.kind === 'text' ? e.textOf(event) : '';
  const edited = event.kind === 'text' && e.isEdited(event);
  const [editing, setEditing] = useState(false);
  const bigEmoji = event.kind === 'text' && isEmojiOnly(text);
  const replied = e.event(event.replyTo);
  const profile = e.profileOf(event.author);

  const copy = () => {
    const value = event.kind === 'text' ? text : event.kind === 'promise' ? String(body.text) : event.kind === 'poll' ? [String(body.q), ...((body.options as string[]) ?? []).map((o) => `• ${o}`)].join('\n') : event.kind === 'location' ? `${(body as unknown as LocationBody).lat}, ${(body as unknown as LocationBody).lng}` : sanitizeName(body.name);
    void navigator.clipboard?.writeText(value).then(() => e.toast('Copied', 'success'), () => e.toast("Couldn't copy", 'error'));
  };

  const viewOnce = (body as { viewOnce?: boolean }).viewOnce === true;
  const secret = (body as { secret?: boolean }).secret === true && !viewOnce;
  const [revealed, setRevealed] = useState(false);
  const [readBy, setReadBy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const lastTap = useRef(0);
  const replyCursor = useRef(0);
  // "+": react with any emoji, picked from a small emoji panel.
  const [moreAt, setMoreAt] = useState<{ x: number; y: number } | null>(null);
  const openMore = (el: Element | null) => {
    const r = el?.getBoundingClientRect();
    setMoreAt(r ? { x: r.left, y: r.bottom + 4 } : { x: window.innerWidth / 2 - 160, y: window.innerHeight / 2 - 170 });
  };
  const sticker = (event.kind === 'gif' || event.kind === 'image') && !!(body as { sticker?: boolean }).sticker && !viewOnce;
  const media = (event.kind === 'image' || event.kind === 'location' || event.kind === 'gif' || (event.kind === 'file' && body.video === true)) && !viewOnce;
  const fullTime = new Date(event.ts).toLocaleString([], { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const revoked = !!event.local.revoked;
  const reactions = e.reactionsOf(event.id);

  // "Delete for everyone" is only offered for 5 seconds after sending.
  const [, tick] = useState(0);
  const windowLeft = e.deleteWindowLeft(event);
  useEffect(() => {
    if (windowLeft <= 0) return;
    // Every second near the end; otherwise every half minute (the limit can be an hour or a day).
    const t = window.setTimeout(() => tick((n) => n + 1), windowLeft > 90_000 ? 30_000 : Math.min(1000, windowLeft + 20));
    return () => window.clearTimeout(t);
  });
  const deleteEveryone = () =>
    void e.deleteForEveryone(event.id).then((how) => how === 'me' && e.toast('Too late to delete for everyone, so it was deleted only for you.'));
  const deleteMe = () => window.confirm('Delete this message from this device? Others will still have it.') && void e.deleteLocal([event.id]);
  const react = (r: Reaction) => void e.react(event, r);
  const gestureKind = event.kind === 'hug' || event.kind === 'slap' || event.kind === 'knock';
  const noCopy = event.kind === 'image' || event.kind === 'gif' || gestureKind || event.kind === 'voice' || body.voice === true || viewOnce || (secret && !revealed) || revoked;
  const noForward = revoked || viewOnce || secret || gestureKind || event.kind === 'voice' || event.kind === 'promise' || event.kind === 'poll';
  const isAlbum = !!album && album.length > 1;
  const albumIds = isAlbum ? album!.map((x) => x.id) : [event.id];
  const allStarred = albumIds.every((id) => e.isStarred(id));
  const menuItems = isAlbum
    ? [
        { label: 'Reply', icon: Reply, onSelect: () => onReply(event), hidden: revoked },
        { label: `Forward ${album!.length} photos`, icon: Forward, onSelect: () => actions?.onForward(albumIds), hidden: !actions },
        {
          label: allStarred ? 'Unstar photos' : 'Star photos',
          icon: Star,
          onSelect: () => void (async () => {
            for (const x of album!) await (allStarred ? e.unstar(x.id) : e.isStarred(x.id) ? Promise.resolve() : e.star(x));
          })(),
        },
        { label: 'Select', icon: CheckSquare, onSelect: () => actions?.onSelect(event.id), hidden: !actions },
        { label: 'Read by', icon: CheckCheck, onSelect: () => setReadBy(true), hidden: !mine || !event.conv.startsWith('g:') || revoked },
        {
          label: `Delete ${album!.length} photos for me`,
          icon: Trash2,
          danger: true,
          onSelect: () => window.confirm(`Delete these ${album!.length} photos from this device? Others will still have them.`) && void e.deleteLocal(albumIds),
        },
      ]
    : [
    { label: 'Reply', icon: Reply, onSelect: () => onReply(event), hidden: revoked },
    {
      label: 'Reply privately',
      icon: MessageCircle,
      hidden: revoked || mine || !event.conv.startsWith('g:'),
      onSelect: () => {
        const dm = e.replyPrivately(event);
        if (dm) navigate(`/chat/c/${encodeURIComponent(dm)}`);
      },
    },
    { label: 'Edit', icon: Pencil, onSelect: () => setEditing(true), hidden: !e.canEdit(event) },
    { label: 'Copy', icon: Copy, onSelect: copy, hidden: noCopy },
    { label: 'Forward', icon: Forward, onSelect: () => actions?.onForward([event.id]), hidden: !actions || noForward },
    { label: 'Spotlight', icon: Sparkles, onSelect: () => actions?.onSpotlight(event), hidden: !actions?.canSpotlight || revoked || viewOnce || secret },
    { label: 'Select', icon: CheckSquare, onSelect: () => actions?.onSelect(event.id), hidden: !actions },
    {
      label: e.isStarred(event.id) ? 'Unstar' : 'Star',
      icon: Star,
      hidden: revoked || viewOnce || secret,
      onSelect: () => void (e.isStarred(event.id) ? e.unstar(event.id) : e.star(event)),
    },
    { label: 'Save sticker', icon: Smile, hidden: mine || revoked || !sticker, onSelect: () => void e.saveStickerFrom(event) },
    { label: 'Read by', icon: CheckCheck, onSelect: () => setReadBy(true), hidden: !mine || !event.conv.startsWith('g:') || revoked },
    {
      label: `Delete for everyone (${leftText(windowLeft)})`,
      icon: Undo2,
      danger: true,
      hidden: windowLeft <= 0,
      onSelect: deleteEveryone,
    },
    { label: 'Delete for me', icon: Trash2, danger: true, onSelect: deleteMe },
    ];

  // Right-click: the message's actions, with quick reactions on top.
  const ctx = useContextMenu(
    () => menuItems,
    revoked
      ? undefined
      : (close) => (
          <div className="flex items-center justify-between gap-0.5">
            {e.quickReactions().map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  close();
                  react(r.id);
                }}
                className={`grid size-8 place-items-center rounded-md text-[17px] leading-none transition-transform hover:scale-110 hover:bg-surface ${reactions.mine === r.id ? 'bg-accent-soft' : ''}`}
                aria-label={reactions.mine === r.id ? `Remove ${r.label} reaction` : `React with ${r.label}`}
                title={r.label}
              >
                {r.emoji}
              </button>
            ))}
            <button
              type="button"
              onClick={(ev) => {
                const el = ev.currentTarget;
                close();
                openMore(el);
              }}
              className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface hover:text-ink"
              aria-label="More reactions"
              title="More reactions"
            >
              <SmilePlus className="size-[18px]" />
            </button>
          </div>
        ),
  );
  const stuck = mine && !revoked && e.isStuck(event);
  // @mentions: coloured in the text; a message that mentions me is highlighted.
  const mention = event.kind === 'text' ? e.mentionsOf(event) : null;
  const mentionTags = mention ? [...mention.users.map((u) => `@${u === e.me ? (e.profile?.name ?? '') : e.nameOf(u)}`), ...(mention.everyone ? ['@everyone'] : [])].filter((t) => t.length > 1) : [];
  const mentionsMe = !revoked && e.mentionsMe(event);
  const upload = mine && (event.kind === 'image' || event.kind === 'file') ? e.uploadOf(String(body.fileId)) : null;

  return (
    <div
      className={`group relative flex gap-3 focus-within:z-30 ${mine ? 'justify-end' : 'justify-start'} ${showSender ? 'chat-row-first mt-4' : 'mt-1.5'} ${
        selecting ? `-mx-2 cursor-pointer rounded-lg px-2 sm:-mx-3 sm:px-3 ${selected ? 'bg-accent-soft/70' : 'hover:bg-ink/[0.03]'}` : ''
      }`}
      id={`m-${event.id}`}
      onClickCapture={
        selecting
          ? (ev) => {
              ev.preventDefault();
              ev.stopPropagation();
              actions?.onSelect(event.id);
            }
          : undefined
      }
      role={selecting ? 'checkbox' : undefined}
      aria-checked={selecting ? selected : undefined}
      onContextMenu={selecting ? undefined : ctx.onContextMenu}
    >
      {ctx.menu}
      {selecting && (
        <span className={`mt-1 grid size-5 shrink-0 self-center place-items-center rounded-full border-2 ${selected ? 'border-accent bg-accent text-white' : 'border-line-strong bg-panel'} ${mine ? 'mr-auto' : ''}`} aria-hidden>
          {selected && <Check className="size-3" strokeWidth={3} />}
        </span>
      )}
      {!mine && (
        <span className="w-8 shrink-0 pt-[22px]">{showSender && <Avatar avatar={profile?.avatar} name={e.nameOf(event.author)} seed={event.author} size={32} />}</span>
      )}
      <div className={`flex min-w-0 max-w-[min(82%,640px)] flex-col ${mine ? 'items-end' : 'items-start'}`}>
        {showSender && (
          <p className="chat-meta mb-1 flex items-baseline gap-2 px-0.5 text-muted">
            {!mine && <span className="font-semibold text-ink-soft">{e.nameOf(event.author)}</span>}
            {!mine && e.isSupporter(event.author) && (
              <span title="Supporter" aria-label="Supporter">
                ☕
              </span>
            )}
            {!mine && e.tagOf(event.conv, event.author) && (
              <span className="rounded border border-line px-1 text-[10.5px] font-medium text-muted">{e.tagOf(event.conv, event.author)}</span>
            )}
            <span>{clockTime(event.ts)}</span>
          </p>
        )}
        <div className={`flex items-end gap-1 ${mine ? 'flex-row' : 'flex-row-reverse'}`}>
          <div className="relative min-w-0" title={fullTime}>
            <div
              onDoubleClick={(ev) => {
                if (revoked || selecting || (ev.target as HTMLElement).closest('button, a, input, textarea, audio')) return;
                window.getSelection()?.removeAllRanges();
                if (reactions.mine !== 'like') react('like');
              }}
              onPointerUp={(ev) => {
                // Phones: two taps in quick succession = 👍.
                if (ev.pointerType !== 'touch' || revoked || selecting || (ev.target as HTMLElement).closest('button, a, input, textarea, audio')) return;
                const now = Date.now();
                if (now - lastTap.current < 320) {
                  lastTap.current = 0;
                  if (reactions.mine !== 'like') react('like');
                } else lastTap.current = now;
              }}
              className={`min-w-0 ${
                (bigEmoji || sticker) && !revoked
                  ? ''
                  : `rounded-md ${media && !revoked ? 'p-1' : 'chat-bubble px-3 py-2'} ${mine ? 'bg-bubble-own' : mentionsMe ? 'bg-accent-soft shadow-card ring-2 ring-accent/50' : 'bg-panel shadow-card'}`
              }`}
            >
              {typeof body.fwd === 'number' && !revoked && (
                <p className={`chat-meta mb-1 flex items-center gap-1 italic text-muted ${media ? 'px-1.5 pt-0.5' : ''}`}>
                  <Forward className="size-3" />
                  {body.fwd >= 5 ? 'Forwarded many times' : 'Forwarded'}
                </p>
              )}
              {event.replyTo && !revoked && (
                <button
                  type="button"
                  onClick={() => replied && onJump(replied.id)}
                  className={`mb-1.5 block w-full min-w-0 max-w-full overflow-hidden rounded border-l-[3px] border-accent bg-ink/[0.05] px-2.5 py-1.5 text-left ${media ? 'm-1 w-[calc(100%-8px)]' : ''}`}
                >
                  <span className="block truncate text-[12px] font-semibold text-ink-soft">
                    {replied ? e.nameOf(replied.author) : 'Message'}
                    {/* A private reply to a group message says which group. */}
                    {replied && replied.conv !== event.conv && replied.conv.startsWith('g:') && (
                      <span className="font-normal text-muted"> · in {(() => { const c = e.convs.get(replied.conv); return c ? e.convTitle(c) : 'a group'; })()}</span>
                    )}
                  </span>
                  <span className="line-clamp-2 whitespace-normal break-words text-[13px] text-muted [overflow-wrap:anywhere]">
                    {replied ? e.describe(replied).slice(0, 240) : 'Original message not available'}
                  </span>
                </button>
              )}
              {revoked ? (
                <p className="chat-text flex items-center gap-1.5 italic text-muted">
                  <Ban className="size-3.5" />
                  {mine ? 'You deleted this message' : 'This message was deleted'}
                </p>
              ) : viewOnce ? (
                <ViewOnceCard event={event} mine={mine} />
              ) : (
              <SecretCover active={secret} revealed={revealed} onReveal={() => setRevealed(true)} onHide={() => setRevealed(false)} media={media}>
              {event.kind === 'text' &&
                (editing ? (
                  <EditBox
                    initial={text}
                    onCancel={() => setEditing(false)}
                    onSave={(t) => {
                      setEditing(false);
                      void e.editMessage(event, t);
                    }}
                  />
                ) : bigEmoji ? (
                  <p className="px-1.5 text-4xl leading-tight">{text}</p>
                ) : (
                  <>
                    <LongText text={text} tags={mentionTags} term={term} />
                    {secret ? null : body.preview ? <LinkCard p={body.preview as LinkPreview} /> : <AutoLinkCard text={text} />}
                  </>
                ))}
              {edited && !editing && !revoked && (
                <button type="button" onClick={() => setHistoryOpen(true)} className="chat-meta mt-0.5 block w-full text-right italic text-muted hover:text-ink hover:underline" title="See edit history">
                  edited
                </button>
              )}
              {event.kind === 'image' &&
                (sticker ? (
                  <PhotoSticker fileId={String(body.fileId)} size={Number(body.size)} />
                ) : album && album.length > 1 ? (
                  <AlbumGrid events={album} onOpen={onOpenImage} />
                ) : (
                  <ImageContent body={body as unknown as FileBody} onOpen={onOpenImage} />
                ))}
              {event.kind === 'file' &&
                (body.voice === true ? (
                  <div>
                    <VoiceNote fileId={String(body.fileId)} duration={typeof body.duration === 'number' ? body.duration : undefined} mine={mine} />
                    {!e.hasFile(String(body.fileId)) && <TransferStatus fileId={String(body.fileId)} size={Number(body.size)} />}
                  </div>
                ) : body.video === true ? (
                  <VideoContent body={body as unknown as FileBody} onOpen={onOpenImage} />
                ) : (
                  <FileContent body={body as unknown as FileBody} />
                ))}
              {event.kind === 'location' && <LocationContent body={body as unknown as LocationBody} />}
              {event.kind === 'gif' && <GifContent body={body as unknown as GifBody} />}
              {event.kind === 'promise' && <PromiseCard event={event} mine={mine} />}
              {event.kind === 'poll' && <PollCard event={event} />}
              {event.kind === 'voice' && <VoiceCard event={event} mine={mine} />}
              {gestureKind && (
                <GestureCard kind={event.kind as 'hug' | 'slap' | 'knock'} mine={mine} from={mine ? undefined : e.nameOf(event.author)} />
              )}
              </SecretCover>
              )}
            </div>
            {/* Hover action bar, like Teams */}
            <div
              className={`absolute -top-4 z-10 flex items-center rounded-md border border-line bg-panel shadow-card opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(pointer:coarse)]:hidden ${selecting ? '!hidden' : ''} ${
                mine ? 'right-1' : 'left-1'
              }`}
            >
              {!revoked && (
                <>
                  {e.quickReactions().map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => react(r.id)}
                      className={`grid size-7 place-items-center text-[15px] leading-none transition-transform hover:scale-125 ${reactions.mine === r.id ? 'rounded bg-accent-soft' : ''}`}
                      aria-label={reactions.mine === r.id ? `Remove ${r.label} reaction` : `React with ${r.label}`}
                      aria-pressed={reactions.mine === r.id}
                      title={r.label}
                    >
                      {r.emoji}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={(ev) => openMore(ev.currentTarget)}
                    className="grid size-7 place-items-center text-muted hover:text-ink"
                    aria-label="More reactions"
                    title="More reactions"
                  >
                    <SmilePlus className="size-4" />
                  </button>
                  <span className="mx-0.5 h-4 w-px bg-line" />
                  <button type="button" onClick={() => onReply(event)} className="p-1.5 text-muted hover:text-accent" aria-label="Reply" title="Reply">
                    <Reply className="size-4" />
                  </button>
                </>
              )}
              {windowLeft > 0 && !isAlbum && (
                <button type="button" onClick={deleteEveryone} className="p-1.5 text-danger hover:bg-danger/10" aria-label="Delete for everyone" title={`Delete for everyone (${leftText(windowLeft)} left)`}>
                  <Undo2 className="size-4" />
                </button>
              )}
              <Menu label="Message options" align="right" trigger={<EllipsisVertical className="size-4" />} items={menuItems} />
            </div>
          </div>
          {e.isStarred(event.id) && <Star className="mb-1 size-3 shrink-0 fill-warning text-warning" aria-label="Starred" />}
          {mine && <Ticks status={e.deliveryOf(isAlbum ? album![album!.length - 1] : event)} className="mb-0.5 shrink-0" />}
          {/* Touch devices: actions via the same menu, without hover */}
          <div className={selecting ? 'hidden' : 'hidden [@media(pointer:coarse)]:block'}>
            <Menu
              label="Message options"
              align={mine ? 'right' : 'left'}
              trigger={<EllipsisVertical className="size-4" />}
              items={[
                ...e.quickReactions().map((r) => ({
                  label: `${r.emoji} ${reactions.mine === r.id ? `Remove ${r.label.toLowerCase()}` : r.label}`,
                  onSelect: () => react(r.id),
                  hidden: revoked,
                })),
                { label: 'More reactions…', icon: SmilePlus, onSelect: () => openMore(null), hidden: revoked },
                ...menuItems,
              ]}
            />
          </div>
        </div>
        {mentionsMe && (
          <span className="chat-meta mt-0.5 px-1 font-semibold text-accent">@ Mentioned you</span>
        )}
        {replyIds.length > 0 && !revoked && (
          <button
            type="button"
            onClick={() => {
              // Each tap goes to the next reply.
              const i = replyCursor.current % replyIds.length;
              replyCursor.current = i + 1;
              onJump(replyIds[i]);
            }}
            className="chat-meta mt-0.5 px-1 font-semibold text-accent hover:underline"
          >
            {replyIds.length === 1 ? '1 reply' : `${replyIds.length} replies`}
          </button>
        )}
        {historyOpen && <EditHistoryDialog event={event} onClose={() => setHistoryOpen(false)} />}
        {readBy && <ReadByDialog event={event} onClose={() => setReadBy(false)} />}
        {upload && (
          <span className="chat-meta mt-1 flex items-center gap-2 px-1 text-muted">
            <LoaderCircle className="size-3.5 animate-spin" />
            Sending {upload.total ? Math.floor((upload.sent / upload.total) * 100) : 0}% · {formatBytes(upload.sent)} of {formatBytes(upload.total)}
            <button type="button" onClick={() => e.cancelUpload(String(body.fileId))} className="rounded p-0.5 hover:bg-ink/5 hover:text-ink" aria-label="Cancel sending" title="Cancel sending">
              <X className="size-3.5" />
            </button>
          </span>
        )}
        {stuck && !selecting && (
          <span className="chat-meta mt-1 flex items-center gap-1.5 px-1 text-danger">
            <CircleAlert className="size-3.5" />
            Not sent
            <button type="button" onClick={() => e.retrySend(event)} className="inline-flex items-center gap-1 font-semibold text-accent hover:underline">
              <RotateCcw className="size-3" />
              Retry
            </button>
          </span>
        )}
        {moreAt && <ReactionPicker x={moreAt.x} y={moreAt.y} onPick={(em) => react(em)} onClose={() => setMoreAt(null)} />}
        {!revoked && reactions.order.length > 0 && (
          <div className={`relative z-[1] -mt-1 mb-0.5 flex max-w-full px-1 hover:z-40 focus-within:z-40 ${mine ? 'mr-5 justify-end' : 'ml-1'}`}>
            <ReactionBar reactions={reactions} onReact={react} />
          </div>
        )}
      </div>
    </div>
  );
}

/** 42 s · 12 min · 3 h */
function leftText(ms: number): string {
  const sec = Math.ceil(ms / 1000);
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.ceil(sec / 60)} min`;
  return `${Math.ceil(sec / 3600)} h`;
}

/** "edited": every version of the message, oldest first. */
function EditHistoryDialog({ event, onClose }: { event: StoredEvent; onClose: () => void }) {
  const e = useEngine();
  const list = e.editHistoryOf(event);
  return (
    <Modal title="Edit history" onClose={onClose}>
      <div className="space-y-2 p-4 sm:p-5">
        {list.map((v, i) => (
          <div key={i} className={`rounded-lg border px-3 py-2 ${i === list.length - 1 ? 'border-accent bg-accent-soft/40' : 'border-line'}`}>
            <p className="mb-0.5 text-[11.5px] font-medium text-muted">
              {i === 0 ? 'Original' : i === list.length - 1 ? 'Now' : `Edit ${i}`} · {new Date(v.ts).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
            </p>
            <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{v.text}</p>
          </div>
        ))}
      </div>
    </Modal>
  );
}

/** Group message info: who read it, who has it but hasn't read it, and who hasn't got it yet. */
function ReadByDialog({ event, onClose }: { event: StoredEvent; onClose: () => void }) {
  const e = useEngine();
  const g = e.groups.get(event.conv.slice(2));
  const others = [...(g?.members.keys() ?? [])].filter((u) => u !== e.me);
  const read = others.filter((u) => event.local.receipts[u] === 'read');
  const delivered = others.filter((u) => event.local.receipts[u] === 'delivered');
  const waiting = others.filter((u) => !event.local.receipts[u]);
  const section = (title: string, list: string[], icon: ReactNode, empty: string) => (
    <div>
      <p className="mb-1.5 flex items-center gap-1.5 text-[12.5px] font-semibold text-ink-soft">
        {icon}
        {title} · {list.length}
      </p>
      {list.length ? (
        <ul className="space-y-1">
          {list.map((u) => (
            <li key={u} className="flex items-center gap-2.5 rounded-md px-1 py-1">
              <Avatar avatar={e.profileOf(u)?.avatar} name={e.nameOf(u)} seed={u} size={28} />
              <span className="truncate text-sm">{e.nameOf(u)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-1 text-[12.5px] text-muted">{empty}</p>
      )}
    </div>
  );
  return (
    <Modal title="Read by" onClose={onClose}>
      <div className="space-y-4 p-4 sm:p-5">
        <p className="line-clamp-2 rounded-md border-l-[3px] border-accent bg-surface px-3 py-1.5 text-[13px] text-ink-soft [overflow-wrap:anywhere]">{e.describe(event)}</p>
        {section('Read', read, <CheckCheck className="size-4 text-accent" />, 'Nobody yet.')}
        {section('Delivered, not read', delivered, <CheckCheck className="size-4 text-muted" />, 'Nobody.')}
        {section('Not delivered yet', waiting, <Check className="size-4 text-muted" />, 'Everyone has it.')}
        <p className="text-[12px] text-muted">People who joined after this message aren't listed. Read receipts arrive when their app is open.</p>
      </div>
    </Modal>
  );
}

type Reactions = ReturnType<ReturnType<typeof useEngine>['reactionsOf']>;
const emojiOf = (id: string) => REACTIONS.find((x) => x.id === id)?.emoji ?? id;
const labelOf = (id: string) => REACTIONS.find((x) => x.id === id)?.label ?? id;

/**
 * Reactions as one compact pill: each emoji once, with a count when more than
 * one person used it. Hover (or focus) an emoji to see who; click it to add or
 * take back yours. On touch screens a tap opens the list of who reacted.
 */
function ReactionBar({ reactions, onReact }: { reactions: Reactions; onReact: (r: string) => void }) {
  const e = useEngine();
  const [sheet, setSheet] = useState(false);
  const coarse = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
  const total = reactions.order.reduce((n, id) => n + (reactions.counts[id] ?? 0), 0);
  const nameOf = (u: string) => (u === e.me ? 'You' : e.nameOf(u));
  return (
    <>
      <div className="inline-flex h-7 items-center rounded-full border border-line bg-panel px-0.5 shadow-sm" role="group" aria-label={`Reactions: ${total}`}>
        {reactions.order.map((id) => {
          const who = reactions.who[id] ?? [];
          const mineHere = reactions.mine === id;
          const names = who.map(nameOf);
          return (
            <span key={id} className="group/rx relative">
              <button
                type="button"
                onClick={() => (coarse ? setSheet(true) : onReact(id))}
                aria-pressed={mineHere}
                aria-label={`${labelOf(id)}: ${names.join(', ')}${mineHere ? '. Click to remove yours' : ''}`}
                className={`inline-flex h-6 items-center gap-0.5 rounded-full px-1.5 text-[12px] font-semibold tabular-nums transition-colors ${
                  mineHere ? 'bg-accent-soft text-accent' : 'text-ink-soft hover:bg-surface'
                }`}
              >
                <span className="text-[14px] leading-none">{emojiOf(id)}</span>
                {who.length > 1 && <span>{who.length}</span>}
              </button>
              {/* Who reacted with this emoji: shown on hover or keyboard focus. */}
              <span
                role="tooltip"
                className="pointer-events-none invisible absolute bottom-full left-1/2 z-30 mb-1.5 w-max max-w-[220px] -translate-x-1/2 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-left opacity-0 shadow-pop transition-opacity group-focus-within/rx:visible group-focus-within/rx:opacity-100 group-hover/rx:visible group-hover/rx:opacity-100 [@media(pointer:coarse)]:hidden"
              >
                <span className="mb-1 flex items-center gap-1.5 text-[11.5px] font-semibold text-muted">
                  <span className="text-[14px]">{emojiOf(id)}</span>
                  {labelOf(id) !== id ? labelOf(id) : ''} · {who.length}
                </span>
                {who.slice(0, 8).map((u) => (
                  <span key={u} className="flex items-center gap-1.5 py-0.5 text-[12.5px] text-ink">
                    <Avatar avatar={u === e.me ? e.profile?.avatar : e.profileOf(u)?.avatar} name={u === e.me ? (e.profile?.name ?? '') : e.nameOf(u)} seed={u} size={18} />
                    <span className="truncate">{nameOf(u)}</span>
                  </span>
                ))}
                {who.length > 8 && <span className="block pt-0.5 text-[11.5px] text-muted">and {who.length - 8} more</span>}
                {mineHere && <span className="block pt-1 text-[11px] text-muted">Click to remove yours</span>}
              </span>
            </span>
          );
        })}
        {reactions.order.length > 1 && <span className="px-1 text-[12px] font-semibold tabular-nums text-muted">{total}</span>}
      </div>
      {sheet && (
        <Modal title="Reactions" onClose={() => setSheet(false)}>
          <div className="space-y-3 p-4 sm:p-5">
            {reactions.order.map((id) => (
              <div key={id}>
                <p className="mb-1 flex items-center gap-2 text-[13px] font-semibold text-ink-soft">
                  <span className="text-lg">{emojiOf(id)}</span>
                  {(reactions.who[id] ?? []).length}
                </p>
                {(reactions.who[id] ?? []).map((u) => (
                  <div key={u} className="flex items-center gap-2.5 py-1">
                    <Avatar avatar={u === e.me ? e.profile?.avatar : e.profileOf(u)?.avatar} name={u === e.me ? (e.profile?.name ?? '') : e.nameOf(u)} seed={u} size={28} />
                    <span className="flex-1 text-sm">{nameOf(u)}</span>
                    {u === e.me && (
                      <button
                        type="button"
                        onClick={() => {
                          onReact(id);
                          setSheet(false);
                        }}
                        className="text-[12.5px] font-semibold text-danger"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}

export interface MessageActions {
  onSelect: (id: string) => void;
  onForward: (ids: string[]) => void;
  onSpotlight: (e: StoredEvent) => void;
  canSpotlight: boolean;
}

function TransferStatus({ fileId, size }: { fileId: string; size: number }) {
  const e = useEngine();
  const t = e.transferOf(fileId);
  if (t.status === 'downloading') {
    const pct = t.total ? Math.floor((t.received / t.total) * 100) : 0;
    return (
      <span className="flex items-center gap-2 text-[12px] text-muted">
        <LoaderCircle className="size-3.5 animate-spin" />
        {pct}% · {formatBytes(t.received)} of {formatBytes(size)}
        <button type="button" onClick={() => e.cancelDownload(fileId)} className="rounded p-0.5 hover:bg-ink/5 hover:text-ink" aria-label="Cancel download">
          <X className="size-3.5" />
        </button>
      </span>
    );
  }
  if (t.status === 'failed' || t.status === 'cancelled' || t.status === 'missing') {
    return (
      <span className="flex flex-wrap items-center gap-2 text-[12px] text-muted">
        {t.status === 'failed' ? t.reason : t.status === 'cancelled' ? 'Download cancelled.' : 'Not downloaded.'}
        <button type="button" onClick={() => void e.download(fileId)} className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
          {t.status === 'missing' ? <Download className="size-3.5" /> : <RotateCcw className="size-3.5" />}
          {t.status === 'missing' ? `Download (${formatBytes(size)})` : 'Retry'}
        </button>
      </span>
    );
  }
  return null;
}

/**
 * Photos sent together, as one grid: 2 side by side, 3 as one wide and two
 * small, 4 as 2 × 2, more as 2 × 2 with "+N" on the last tile.
 */
function AlbumGrid({ events, onOpen }: { events: StoredEvent[]; onOpen: (fileId: string) => void }) {
  const shown = events.slice(0, 4);
  const extra = events.length - shown.length;
  const caption = (events[0].body as Record<string, unknown>).caption;
  return (
    <div className="w-[min(300px,68vw)]">
      <div className="grid grid-cols-2 gap-1 overflow-hidden rounded-xl">
        {shown.map((ev, i) => (
          <AlbumTile
            key={ev.id}
            event={ev}
            wide={events.length === 3 && i === 0}
            more={i === 3 && extra > 0 ? extra : 0}
            anchor={i > 0}
            onOpen={onOpen}
          />
        ))}
      </div>
      {/* The rest are still in the chat (for search and "Go to message"), just not drawn. */}
      {events.slice(4).map((ev) => (
        <span key={ev.id} id={`m-${ev.id}`} className="sr-only" />
      ))}
      {typeof caption === 'string' && caption && <p className="chat-text mt-1.5 whitespace-pre-wrap px-1.5 pb-0.5 [overflow-wrap:anywhere]">{caption}</p>}
    </div>
  );
}

function AlbumTile({ event, wide, more, anchor, onOpen }: { event: StoredEvent; wide: boolean; more: number; anchor: boolean; onOpen: (fileId: string) => void }) {
  const e = useEngine();
  const b = event.body as unknown as FileBody;
  const url = useFileUrl(b.fileId);
  const t = e.transferOf(b.fileId);
  return (
    <button
      type="button"
      // The first photo's id is on the message row already.
      id={anchor ? `m-${event.id}` : undefined}
      onClick={() => url && onOpen(b.fileId)}
      className={`relative block overflow-hidden bg-subtle ${wide ? 'col-span-2 aspect-[2/1]' : 'aspect-square'}`}
      aria-label={more ? `Open photo (${more} more)` : url ? 'Open photo' : 'Photo loading'}
    >
      {url ? (
        <img src={url} alt={b.caption ?? 'Photo'} className="size-full object-cover" />
      ) : b.thumb ? (
        <img src={b.thumb} alt="" className="size-full scale-110 object-cover blur-md" />
      ) : null}
      {!url && (
        <span className="absolute inset-0 grid place-items-center">
          {t.status === 'downloading' ? (
            <LoaderCircle className="size-6 animate-spin text-white drop-shadow" />
          ) : t.status !== 'done' ? (
            <span
              role="button"
              tabIndex={0}
              onClick={(ev) => {
                ev.stopPropagation();
                void e.download(b.fileId);
              }}
              className="grid size-9 place-items-center rounded-full bg-black/50 text-white"
              aria-label="Download photo"
            >
              <Download className="size-4" />
            </span>
          ) : null}
        </span>
      )}
      {more > 0 && <span className="absolute inset-0 grid place-items-center bg-black/50 text-2xl font-semibold text-white">+{more}</span>}
    </button>
  );
}

/** A sticker made from someone's photo: shown without a bubble. */
function PhotoSticker({ fileId, size }: { fileId: string; size: number }) {
  const url = useFileUrl(fileId);
  if (!url) return <TransferStatus fileId={fileId} size={size} />;
  return <img src={url} alt="Sticker" className="block size-[140px] object-contain" draggable={false} />;
}

function ImageContent({ body, onOpen }: { body: FileBody; onOpen: (fileId: string) => void }) {
  const url = useFileUrl(body.fileId);
  const ratio = body.width && body.height ? Math.min(1.6, Math.max(0.6, body.height / body.width)) : 0.75;
  return (
    <div>
      <button
        type="button"
        onClick={() => url && onOpen(body.fileId)}
        className="relative block w-[280px] max-w-full overflow-hidden rounded-xl bg-subtle"
        style={{ aspectRatio: `1 / ${ratio}` }}
        aria-label={url ? 'Open photo' : 'Photo loading'}
      >
        {url ? (
          <img src={url} alt={body.caption ?? 'Photo'} className="size-full object-cover" />
        ) : body.thumb ? (
          <img src={body.thumb} alt="" className="size-full scale-110 object-cover blur-md" />
        ) : (
          <span className="flex size-full items-center justify-center text-muted">
            <ImageOff className="size-6" />
          </span>
        )}
      </button>
      {!url && (
        <div className="px-2 pt-1.5">
          <TransferStatus fileId={body.fileId} size={body.size} />
        </div>
      )}
      {body.caption && <p className="whitespace-pre-wrap break-words px-2 pt-1.5 text-[14.5px]">{linkify(body.caption)}</p>}
    </div>
  );
}

/** "1:05" from seconds. */
function clock(s: number) {
  const t = Math.max(0, Math.round(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** A video in the chat: its poster frame with ▶ and the length. Tap to play it in the viewer. */
function VideoContent({ body, onOpen }: { body: FileBody; onOpen: (fileId: string) => void }) {
  const url = useFileUrl(body.fileId);
  const ratio = body.width && body.height ? Math.min(1.6, Math.max(0.56, body.height / body.width)) : 0.5625;
  const cover = body.poster ?? body.thumb;
  return (
    <div>
      <button
        type="button"
        onClick={() => url && onOpen(body.fileId)}
        className="relative block w-[280px] max-w-full overflow-hidden rounded-xl bg-black"
        style={{ aspectRatio: `1 / ${ratio}` }}
        aria-label={url ? 'Play video' : 'Video loading'}
      >
        {cover ? (
          <img src={cover} alt={body.caption ?? 'Video'} className={`size-full object-cover ${body.poster ? '' : 'scale-110 blur-md'}`} draggable={false} />
        ) : url ? (
          <video src={url} muted playsInline preload="metadata" className="size-full object-cover" />
        ) : (
          <span className="flex size-full items-center justify-center text-white/60">
            <Film className="size-7" />
          </span>
        )}
        <span className="pointer-events-none absolute inset-0 grid place-items-center">
          <span className={`grid size-12 place-items-center rounded-full text-white shadow-lg ${url ? 'bg-black/55' : 'bg-black/35'}`}>
            {url ? <Play className="size-5 translate-x-0.5" fill="currentColor" /> : <Film className="size-5" />}
          </span>
        </span>
        {typeof body.duration === 'number' && (
          <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded bg-black/60 px-1.5 py-px text-[11.5px] font-medium tabular-nums text-white">{clock(body.duration)}</span>
        )}
      </button>
      {!url && (
        <div className="px-2 pt-1.5">
          <TransferStatus fileId={body.fileId} size={body.size} />
        </div>
      )}
      {body.caption && <p className="whitespace-pre-wrap break-words px-2 pt-1.5 text-[14.5px]">{linkify(body.caption)}</p>}
    </div>
  );
}

function FileContent({ body }: { body: FileBody }) {
  const e = useEngine();
  const url = useFileUrl(body.fileId);
  const name = sanitizeName(body.name);
  const ext = extOf(name).toUpperCase();
  return (
    <div className="w-[300px] max-w-full">
      <div className="flex items-center gap-3 rounded-lg bg-ink/[0.04] p-2.5">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-panel text-accent shadow-card">
          <FileText className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium" title={name}>
            {name}
          </span>
          <span className="block text-[12px] text-muted">
            {ext || 'File'} · {formatBytes(body.size)}
          </span>
        </span>
        {url && (
          <a
            href={url}
            download={name}
            className="rounded-md p-2 text-muted hover:bg-panel hover:text-ink"
            aria-label={`Download ${name}`}
            onClick={() => e.toast(`Saving ${name}`, 'info')}
          >
            <Download className="size-[18px]" />
          </a>
        )}
      </div>
      {!url && (
        <div className="pt-1.5">
          <TransferStatus fileId={body.fileId} size={body.size} />
        </div>
      )}
      {body.caption && <p className="whitespace-pre-wrap break-words pt-1.5 text-[14.5px]">{linkify(body.caption)}</p>}
    </div>
  );
}

function LocationContent({ body }: { body: LocationBody }) {
  return (
    <a
      href={mapsLink(body.lat, body.lng)}
      target="_blank"
      rel="noopener noreferrer"
      className="flex w-[280px] max-w-full items-center gap-3 rounded-xl bg-ink/[0.04] p-3 hover:bg-ink/[0.07]"
      aria-label="Open location in Maps"
    >
      <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
        <MapPin className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{body.label || (body.current ? 'Current location' : 'Shared location')}</span>
        <span className="block text-[12px] text-muted tabular">
          {formatCoord(body.lat, body.lng)}
          {body.accuracy ? ` · ±${body.accuracy} m` : ''}
        </span>
        <span className="mt-1 inline-flex items-center gap-1 text-[13px] font-medium text-accent">
          <ExternalLink className="size-3.5" />
          Open in Maps
        </span>
      </span>
    </a>
  );
}

function GifContent({ body }: { body: GifBody }) {
  const [failed, setFailed] = useState(false);
  const w = Math.min(260, body.width);
  if (failed) return <p className="px-2 py-1.5 text-[13px] text-muted">{body.sticker ? 'Sticker' : 'GIF'} couldn't be loaded.</p>;
  return (
    <img
      src={body.url}
      alt={body.title || (body.sticker ? 'Sticker' : 'GIF')}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`block max-w-full ${body.sticker ? '' : 'rounded'}`}
      style={{ width: w, aspectRatio: `${body.width} / ${body.height}` }}
    />
  );
}

/**
 * Secret (spoiler) message: content stays blurred until clicked, and is
 * masked again whenever the chat is reopened.
 */
function SecretCover({
  active,
  revealed,
  onReveal,
  onHide,
  media,
  children,
}: {
  active: boolean;
  revealed: boolean;
  onReveal: () => void;
  onHide: () => void;
  media: boolean;
  children: React.ReactNode;
}) {
  if (!active) return <>{children}</>;
  if (revealed) {
    return (
      <div>
        {children}
        <button type="button" onClick={onHide} className={`mt-1 inline-flex items-center gap-1 text-[11.5px] font-medium text-muted hover:text-ink ${media ? 'px-2 pb-1' : ''}`}>
          <EyeOff className="size-3.5" />
          Hide
        </button>
      </div>
    );
  }
  return (
    <div className="relative min-h-[44px] min-w-[230px] overflow-hidden rounded">
      <div className={`pointer-events-none select-none ${media ? 'blur-2xl' : 'blur-[7px]'}`} aria-hidden="true">
        {children}
      </div>
      <button type="button" onClick={onReveal} className="absolute inset-0 flex items-center justify-center" aria-label="Secret message. Click to view.">
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-panel/95 px-3 py-1 text-[12.5px] font-semibold text-ink shadow-card">
          <Eye className="size-3.5 text-accent" />
          Secret message · click to view
        </span>
      </button>
    </div>
  );
}

/** View-once placeholder: open once (receiver), or see whether it was opened (sender). */
function ViewOnceCard({ event, mine }: { event: StoredEvent; mine: boolean }) {
  const e = useEngine();
  const [busy, setBusy] = useState(false);
  const [snapshot, setSnapshot] = useState<ViewOnceSnapshot | null>(null);
  const label = e.describe(event);
  const opened = event.local.opened || (mine && e.deliveryOf(event) === 'read');
  const b = event.body as Record<string, unknown>;
  const needsFile = (event.kind === 'image' || event.kind === 'file') && !event.local.opened;
  const ready = !needsFile || e.hasFile(String(b.fileId));

  // Opening deletes the stored copy at once, so the card flips to "Opened" while the viewer is still showing.
  const viewer = snapshot && <ViewOnceViewer snapshot={snapshot} onClose={() => setSnapshot(null)} />;
  if (mine || opened) {
    return (
      <>
      {viewer}
      <div className="flex items-center gap-2.5 py-0.5">
        <Flame className={`size-5 shrink-0 ${opened ? 'text-muted' : 'text-accent'}`} />
        <span>
          <span className={`block text-[14px] font-semibold ${opened ? 'text-muted' : ''}`}>{label}</span>
          <span className="block text-[12px] text-muted">{opened ? 'Opened' : 'Not opened yet'}</span>
        </span>
      </div>
      </>
    );
  }
  return (
    <>
      <button
        type="button"
        disabled={!ready || busy}
        onClick={async () => {
          setBusy(true);
          setSnapshot(await e.takeViewOnce(event.id));
          setBusy(false);
        }}
        className="flex items-center gap-2.5 py-0.5 text-left disabled:opacity-60"
      >
        <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-white">
          <Flame className="size-[18px]" />
        </span>
        <span>
          <span className="block text-[14px] font-semibold">{label}</span>
          <span className="block text-[12px] text-muted">{ready ? 'Click to open · you can view it once' : 'Downloading…'}</span>
        </span>
      </button>
      {!ready && <TransferStatus fileId={String(b.fileId)} size={Number(b.size)} />}
      {viewer}
    </>
  );
}

/** Full-screen one-time viewer. The stored content is already deleted; closing discards this copy. */
function ViewOnceViewer({ snapshot, onClose }: { snapshot: ViewOnceSnapshot; onClose: () => void }) {
  const e = useEngine();
  const close = () => {
    if (snapshot.url) URL.revokeObjectURL(snapshot.url);
    onClose();
  };
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => ev.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const b = snapshot.body;
  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black/90 text-white" role="dialog" aria-modal="true" aria-label="View once">
      <div className="flex h-14 shrink-0 items-center gap-3 px-4">
        <Flame className="size-5 text-[#8f94f8]" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{e.nameOf(snapshot.author)}</p>
          <p className="text-[12px] text-white/60">View once · it disappears when you close it</p>
        </div>
        <button type="button" onClick={close} className="rounded-md p-2 hover:bg-white/10" aria-label="Close">
          <X className="size-5" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4" onClick={(ev) => ev.target === ev.currentTarget && close()}>
        {snapshot.kind === 'text' && <p className="max-w-2xl whitespace-pre-wrap break-words text-center text-xl leading-relaxed">{String(b.text ?? '')}</p>}
        {snapshot.kind === 'image' && snapshot.url && (
          <figure className="flex max-h-full flex-col items-center gap-3">
            <img src={snapshot.url} alt="" className="max-h-[80vh] max-w-full select-none object-contain" draggable={false} />
            {typeof b.caption === 'string' && b.caption && <figcaption className="max-w-xl text-center text-[15px] text-white/85">{b.caption}</figcaption>}
          </figure>
        )}
        {snapshot.kind === 'gif' && <img src={String(b.url)} alt="" referrerPolicy="no-referrer" className="max-h-full max-w-full object-contain" />}
        {snapshot.kind === 'file' && snapshot.url && b.video === true && (
          <figure className="flex max-h-full flex-col items-center gap-3">
            <video src={snapshot.url} controls autoPlay playsInline controlsList="nodownload" className="max-h-[80vh] max-w-full bg-black" />
            {typeof b.caption === 'string' && b.caption && <figcaption className="max-w-xl text-center text-[15px] text-white/85">{b.caption}</figcaption>}
          </figure>
        )}
        {snapshot.kind === 'file' && snapshot.url && b.video !== true && (
          <div className="rounded-lg bg-white/10 p-6 text-center">
            <FileText className="mx-auto size-10" />
            <p className="mt-3 font-semibold">{sanitizeName(b.name)}</p>
            <p className="text-sm text-white/60">{formatBytes(Number(b.size))}</p>
            <a href={snapshot.url} download={sanitizeName(b.name)} className="mt-4 inline-flex items-center gap-2 rounded-md bg-white px-4 py-2 text-sm font-semibold text-black">
              <Download className="size-4" />
              Save a copy
            </a>
          </div>
        )}
        {snapshot.kind === 'location' && (
          <div className="rounded-lg bg-white/10 p-6 text-center">
            <MapPin className="mx-auto size-10" />
            <p className="mt-3 font-semibold">{String(b.label ?? 'Shared location')}</p>
            <p className="text-sm text-white/70">{formatCoord(Number(b.lat), Number(b.lng))}</p>
            <a href={mapsLink(Number(b.lat), Number(b.lng))} target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex items-center gap-2 rounded-md bg-white px-4 py-2 text-sm font-semibold text-black">
              <ExternalLink className="size-4" />
              Open in Maps
            </a>
          </div>
        )}
      </div>
    </div>
  );
}

// ---- Text formatting: *bold* _italic_ ~strike~ `code` ||spoiler|| and "- " bullets

const INLINE =
  /(\|\|[^|\n]+?\|\|)|(`[^`\n]+`)|(?<![\p{L}\p{N}*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\p{L}\p{N}*])|(?<![\p{L}\p{N}_])_(?!\s)([^_\n]+?)(?<!\s)_(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}~])~(?!\s)([^~\n]+?)(?<!\s)~(?![\p{L}\p{N}~])/gu;

/** Formatting inside one piece of plain text (links are handled before this). */
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(INLINE)) {
    const i = m.index ?? 0;
    if (i > last) out.push(text.slice(last, i));
    const k = `${key}-${n++}`;
    if (m[1]) out.push(<Spoiler key={k}>{m[1].slice(2, -2)}</Spoiler>);
    else if (m[2]) out.push(<code key={k} className="rounded bg-ink/[0.08] px-1 py-px font-mono text-[0.9em]">{m[2].slice(1, -1)}</code>);
    else if (m[3]) out.push(<strong key={k} className="font-semibold">{m[3]}</strong>);
    else if (m[4]) out.push(<em key={k}>{m[4]}</em>);
    else if (m[5]) out.push(<s key={k}>{m[5]}</s>);
    last = i + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** A message's text with links, formatting and bullet lines. */
function formatRich(text: string): ReactNode[] {
  const lines = text.split('\n');
  const out: ReactNode[] = [];
  lines.forEach((line, li) => {
    const bullet = /^\s*[-•]\s+/.exec(line);
    const content = bullet ? line.slice(bullet[0].length) : line;
    const parts = linkify(content).flatMap((node, pi): ReactNode[] => (typeof node === 'string' ? inline(node, `${li}-${pi}`) : [node]));
    if (bullet) {
      out.push(
        <span key={`b${li}`} className="flex gap-2 pl-1">
          <span aria-hidden>•</span>
          <span className="min-w-0">{parts}</span>
        </span>,
      );
    } else {
      out.push(...parts);
      if (li < lines.length - 1 && !/^\s*[-•]\s+/.test(lines[li + 1] ?? '')) out.push('\n');
    }
  });
  return out;
}

/** ||Spoiler||: blurred until tapped. */
function Spoiler({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span
      role="button"
      tabIndex={0}
      onClick={(ev) => {
        ev.stopPropagation();
        setOpen(true);
      }}
      onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && setOpen(true)}
      className={`rounded px-0.5 transition ${open ? 'bg-ink/[0.06]' : 'cursor-pointer select-none bg-ink/20 text-transparent blur-[3px] hover:blur-[2px]'}`}
      aria-label={open ? undefined : 'Spoiler: tap to show'}
      title={open ? undefined : 'Tap to show'}
    >
      {children}
    </span>
  );
}

/** Marks "Search in chat" matches in a message. */
function withSearch(nodes: ReactNode[], term: string): ReactNode[] {
  if (!term) return nodes;
  const re = new RegExp(`(${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  return nodes.flatMap((n, i): ReactNode[] =>
    typeof n !== 'string'
      ? [n]
      : n.split(re).map((part, j) =>
          part.toLowerCase() === term ? (
            <mark key={`s${i}-${j}`} className="rounded bg-warning/40 px-0.5 text-ink">
              {part}
            </mark>
          ) : (
            part
          ),
        ),
  );
}

/** Colours "@Name" and "@everyone" in a message. */
function withMentions(nodes: ReactNode[], tags: string[]): ReactNode[] {
  if (!tags.length) return nodes;
  const re = new RegExp(`(${tags.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'g');
  return nodes.flatMap((n, i): ReactNode[] =>
    typeof n !== 'string'
      ? [n]
      : n.split(re).map((part, j) =>
          tags.includes(part) ? (
            <span key={`${i}-${j}`} className="rounded bg-accent/10 px-0.5 font-semibold text-accent">
              {part}
            </span>
          ) : (
            part
          ),
        ),
  );
}

/** Long messages are cut to 8 lines with "Show more" / "Show less". */
function LongText({ text, tags = [], term = '' }: { text: string; tags?: string[]; term?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const check = () => setClipped(el.scrollHeight > el.clientHeight + 2);
    check();
    // Re-check when the width changes (window resized, panel opened).
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, open]);
  return (
    <>
      <p ref={ref} className={`chat-text whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${open ? '' : 'line-clamp-[8]'}`}>
        {withSearch(withMentions(formatRich(text), tags), term)}
      </p>
      {(clipped || open) && (
        <button type="button" onClick={() => setOpen((o) => !o)} className="chat-meta mt-1 font-semibold text-accent hover:underline">
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  );
}

/** Edits a sent text in place. Enter saves, Escape cancels. */
function EditBox({ initial, onSave, onCancel }: { initial: string; onSave: (text: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  // Grow with the text (wrapped lines included), up to about 10 lines, then scroll.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight + 2, 260)}px`;
  }, [value]);
  // Start with the cursor at the end of the text.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  return (
    <div className="w-[min(420px,72vw)] max-w-full">
      <textarea
        ref={ref}
        value={value}
        onChange={(ev) => setValue(ev.target.value)}
        onKeyDown={(ev) => {
          if (ev.key === 'Escape') onCancel();
          if (ev.key === 'Enter' && !ev.shiftKey && !ev.nativeEvent.isComposing) {
            ev.preventDefault();
            if (value.trim()) onSave(value);
          }
        }}
        rows={1}
        maxLength={8000}
        aria-label="Edit message"
        className="chat-text block w-full resize-none overflow-y-auto rounded border border-accent bg-panel px-2 py-1.5 leading-snug [overflow-wrap:anywhere] focus:outline-none"
      />
      <div className="mt-1 flex items-center justify-end gap-1">
        <span className="mr-auto text-[11.5px] text-muted">Enter to save · Esc to cancel</span>
        <button type="button" onClick={onCancel} className="rounded p-1 text-muted hover:bg-subtle hover:text-ink" aria-label="Cancel editing">
          <X className="size-4" />
        </button>
        <button type="button" onClick={() => value.trim() && onSave(value)} className="rounded p-1 text-accent hover:bg-accent-soft" aria-label="Save edit">
          <Check className="size-4" />
        </button>
      </div>
    </div>
  );
}

export function SystemMessage({ text }: { text: string }) {
  return (
    <div className="my-3 flex justify-center">
      <span className="max-w-[85%] text-center text-[12px] text-muted">{text}</span>
    </div>
  );
}
