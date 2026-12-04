import {
  Archive,
  PanelLeftClose,
  PanelLeftOpen,
  ArrowDown,
  ArrowUp,
  ShieldAlert,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
  Search,
  Camera,
  CheckSquare,
  Copy,
  DoorOpen,
  Forward,
  Lock,
  LockOpen,
  LogOut,
  Palette,
  PawPrint,
  X,
  ArrowLeft,
  BellOff,
  Ban,
  EllipsisVertical,
  Eraser,
  Hand,
  Heart,
  Phone,
  Info,
  LoaderCircle,
  Pin,
  Server,
  Trash2,
  Upload,
  UserPlus,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Button } from '../../../ui/Button';
import { useEngine } from '../hooks';
import { sanitizeName } from '../lib/media';
import { dayLabel } from '../lib/time';
import type { Conversation, StoredEvent } from '../lib/types';
import { Avatar } from '../../../ui/avatar/Avatar';
import { Composer } from './Composer';
import { ImageViewer } from './ImageViewer';
import { Menu } from '../../../ui/Menu';
import { Message, SystemMessage } from './Message';
import { deleteChatPrompt } from './deleteChat';
import { MoodBadge, MoodButton } from './Mood';
import { MeterInline } from './Meter';
import { HugOverlay, KnockOverlay, SlapOverlay } from './Effects';
import { BackgroundDialog, ForwardDialog, HereNow, LockSetupDialog, MuteDialog, SpotlightBar, SpotlightDialog, UnlockDialog, UnlockForm, mutedUntilText } from './ChatExtras';
import type { MessageActions } from './Message';
import { AdoptPetDialog, PetDock, usePetView } from './Pet';
import { GroupPictureDialog } from './InfoPanel';
import { ScheduledBar } from './SendLater';
import { setPetView } from '../lib/pet';
import { openCall, useCall } from './VoiceCall';
import type { Gesture } from '../lib/types';
import { PromiseBar } from './Promise';
import { emitBlast, isMessage } from '../lib/engine';


/** Messages drawn per page; older ones load as you scroll up. */
const PAGE = 40;
export function ChatView({
  conv,
  onBack,
  onInfo,
  onInvite,
  showBack,
  onToggleList,
  listHidden,
}: {
  conv: Conversation;
  onBack: () => void;
  onInfo: () => void;
  onInvite: () => void;
  showBack: boolean;
  /** Hide or show the chat list (wider screens). */
  onToggleList?: () => void;
  listHidden?: boolean;
}) {
  const e = useEngine();
  const [replyTo, setReplyTo] = useState<StoredEvent | null>(null);
  const [viewer, setViewer] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dropped, setDropped] = useState<File[] | null>(null);
  const clearDropped = useCallback(() => setDropped(null), []);
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const [dialog, setDialog] = useState<'mute' | 'background' | 'lock-setup' | 'unlock-remove' | 'pet' | 'group-picture' | null>(null);
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [forwardIds, setForwardIds] = useState<string[] | null>(null);
  const [spotlightFor, setSpotlightFor] = useState<StoredEvent | null>(null);
  // "N unread messages": noted the moment the chat opens (before it's marked read).
  const [unreadMark, setUnreadMark] = useState<{ conv: string; id: string; count: number } | null>(null);
  const [unreadAbove, setUnreadAbove] = useState(false);
  useLayoutEffect(() => {
    setUnreadAbove(false);
    if (!conv.unread) return setUnreadMark(null);
    const incoming = events.filter((x) => x.author !== e.me && isMessage(x));
    const first = incoming[Math.max(0, incoming.length - conv.unread)];
    setUnreadMark(first ? { conv: conv.id, id: first.id, count: Math.min(conv.unread, incoming.length) } : null);
  }, [conv.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [search, setSearch] = useState<{ q: string; i: number } | null>(null);
  useEffect(() => setSearch(null), [conv.id]);
  const locked = e.isLocked(conv.id);
  // Verified contact? (and warn if their safety code changed since)
  const [verify, setVerify] = useState<'none' | 'verified' | 'changed'>('none');
  useEffect(() => {
    if (conv.peerId && conv.type === 'dm') void e.verifyState(conv.peerId).then(setVerify);
    else setVerify('none');
  }, [conv.id, conv.peerId, conv.type, e, e.version]);
  const petView = usePetView(conv.id);

  const events = e.eventsOf(conv.id);
  const title = e.convTitle(conv);
  const group = e.group(conv);
  const isGroup = conv.type === 'group';
  const self = e.isSelfChat(conv);
  const contact = conv.peerId ? e.contacts.get(conv.peerId) : undefined;
  const canPost = isGroup ? !!group?.members.has(e.me) && !group.deleted && !conv.joining : contact?.state !== 'blocked';
  const twoPerson = !isGroup && !self && !!conv.peerId && contact?.state === 'contact';
  /** A group I'm still in (not left, not deleted). */
  const activeGroup = isGroup && !!group?.members.has(e.me) && !group?.deleted;

  // Voice calls: in direct chats with contacts and in groups I'm part of.
  const canCall = canPost && !self && (isGroup ? !!group?.valid : contact?.state === 'contact');
  const current = useCall();
  const inCallHere = current?.conv === conv.id;
  const [calling, setCalling] = useState(false);
  const startCall = async () => {
    if (current?.conv === conv.id) return openCall(current.conv, current.code, current.title);
    if (current) return e.toast("You're already in a call. Leave it first.", 'error');
    setCalling(true);
    const code = await e.startVoiceCall(conv.id);
    setCalling(false);
    if (code) openCall(conv.id, code, title);
  };
  const openPromise = twoPerson ? e.openPromise(conv.id) : null;

  // Hugs and slaps: full screen when sent, and for the receiver the first time they see it.
  const [gesture, setGesture] = useState<{ kind: Gesture; incoming: boolean } | null>(null);
  const sendGesture = (kind: Gesture) => {
    void e.sendGesture(conv.id, kind);
    setGesture({ kind, incoming: false });
  };
  const unplayed = twoPerson ? e.unplayedGesture(conv.id) : undefined;
  useEffect(() => {
    if (!unplayed || gesture || locked || document.visibilityState !== 'visible') return;
    e.markPlayed(unplayed);
    setGesture({ kind: unplayed.kind as Gesture, incoming: true });
  }, [unplayed, gesture, e]);

  // Their emoji blasts across the screen the first time I open the chat after they picked or changed it.
  const unseenMood = twoPerson ? e.unseenMood(conv.peerId!) : null;
  useEffect(() => {
    if (!unseenMood || document.visibilityState !== 'visible') return;
    e.markMoodSeen(conv.peerId!, unseenMood.ts);
    emitBlast(unseenMood.emoji);
  }, [unseenMood?.ts, unseenMood?.emoji, conv.peerId, e]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    e.setActive(conv.id);
    setReplyTo(null);
    atBottom.current = true;
    return () => e.setActive(null);
  }, [conv.id, e]);
  // "Go to message" from Starred messages: scroll to it once the chat has drawn.
  useEffect(() => {
    const p = e.pendingJump;
    if (p?.conv !== conv.id) return;
    e.pendingJump = null;
    const t = window.setTimeout(() => jumpRef.current(p.id), 250);
    return () => window.clearTimeout(t);
  }, [conv.id, e]);
  // "Reply privately" from a group: quote that message here.
  useEffect(() => {
    const p = e.pendingReply;
    if (p?.conv !== conv.id) return;
    e.pendingReply = null;
    const target = e.event(p.id);
    if (target) setReplyTo(target);
  }, [conv.id, e]);

  // Mark as read while the chat is open.
  useEffect(() => {
    if (conv.unread) e.markRead(conv.id);
  }, [conv.unread, conv.id, e]);

  // Only the latest PAGE messages are drawn at first; scrolling up draws older
  // ones a page at a time. `anchor` is the oldest drawn message, so new
  // messages arriving never push the ones you're reading out of view.
  const [anchor, setAnchor] = useState<string | null>(null);
  useEffect(() => setAnchor(null), [conv.id]);
  const anchorAt = anchor ? events.findIndex((x) => x.id === anchor) : -1;
  const start = anchorAt >= 0 ? anchorAt : Math.max(0, events.length - PAGE);
  const shown = useMemo(() => (start ? events.slice(start) : events), [events, start]);
  const keepPos = useRef<{ h: number; top: number } | null>(null);
  const loadOlder = () => {
    const el = scroller.current;
    if (!el || keepPos.current || start === 0) return;
    keepPos.current = { h: el.scrollHeight, top: el.scrollTop };
    setAnchor(events[Math.max(0, start - PAGE)].id);
  };
  // Keep what you were looking at in place after older messages are added above.
  useLayoutEffect(() => {
    const el = scroller.current;
    const k = keepPos.current;
    if (!el || !k) return;
    keepPos.current = null;
    el.scrollTop = k.top + (el.scrollHeight - k.h);
  }, [start]);

  // Stick to the bottom when new messages arrive (if already there, or the message is mine).
  // Checked after every update against the last message seen, so it can't be missed.
  const lastId = events[events.length - 1]?.id;
  const lastMine = events[events.length - 1]?.author === e.me;
  const seenLast = useRef<string | undefined>(undefined);
  const pinUntil = useRef(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    const key = `${conv.id}:${lastId}`;
    if (!el || seenLast.current === key) return;
    const opened = !seenLast.current?.startsWith(`${conv.id}:`);
    seenLast.current = key;
    // Opening a chat (or sending) always starts at the newest message, and
    // stays there while the chat finishes drawing (until you scroll yourself).
    if (opened || lastMine) atBottom.current = true;
    if (opened) pinUntil.current = Date.now() + 2000;
    if (atBottom.current) el.scrollTop = el.scrollHeight;
  });

  // Photos, stickers and previews finish loading after the chat is drawn and make
  // it taller: stay at the bottom while that happens (if you were at the bottom).
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner || typeof ResizeObserver === 'undefined') return;
    const pinned = () => Date.now() < pinUntil.current;
    const ro = new ResizeObserver(() => {
      if (atBottom.current || pinned()) el.scrollTop = el.scrollHeight;
    });
    ro.observe(inner);
    ro.observe(el);
    // Just opened: make sure it ends at the bottom, whatever loads late.
    const timers = [100, 400, 1000, 1900].map((ms) =>
      window.setTimeout(() => {
        if (pinned()) el.scrollTop = el.scrollHeight;
        // Unread messages above? Show the "N unread" button.
        const line = document.getElementById('unread-divider');
        setUnreadAbove(!line || line.getBoundingClientRect().bottom < el.getBoundingClientRect().top);
      }, ms),
    );
    // You scrolling (wheel, touch, keys, scrollbar) ends that.
    const release = () => (pinUntil.current = 0);
    el.addEventListener('wheel', release, { passive: true });
    el.addEventListener('touchstart', release, { passive: true });
    el.addEventListener('mousedown', release);
    el.addEventListener('keydown', release);
    return () => {
      ro.disconnect();
      timers.forEach((t) => window.clearTimeout(t));
      el.removeEventListener('wheel', release);
      el.removeEventListener('touchstart', release);
      el.removeEventListener('mousedown', release);
      el.removeEventListener('keydown', release);
    };
  }, [conv.id, locked]);

  const onScroll = () => {
    const el = scroller.current!;
    if (Date.now() < pinUntil.current) {
      // Still opening: stay at the bottom.
      if (el.scrollHeight - el.scrollTop - el.clientHeight > 1) el.scrollTop = el.scrollHeight;
      atBottom.current = true;
      setShowJump(false);
      return;
    }
    // Is the "unread messages" line above what's on screen?
    const line = document.getElementById('unread-divider');
    setUnreadAbove(!line || line.getBoundingClientRect().bottom < el.getBoundingClientRect().top);
    // Near the top: draw the next older page.
    if (el.scrollTop < 300 && start > 0) loadOlder();
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    atBottom.current = near;
    setShowJump(!near);
  };

  // Photos and videos, in order, for the full-screen viewer.
  const gallery = useMemo(
    () => events.filter((x) => (x.kind === 'image' || (x.kind === 'file' && x.body.video === true)) && !x.body.sticker && !x.body.viewOnce && !x.body.secret && e.hasFile(String(x.body.fileId))),
    [events, e],
  );
  const images = useMemo(() => gallery.map((x) => String(x.body.fileId)), [gallery]);
  const videoIds = useMemo(() => new Set(gallery.filter((x) => x.kind === 'file').map((x) => String(x.body.fileId))), [gallery]);

  const [pendingJump, setPendingJump] = useState<string | null>(null);
  const flash = (id: string) => {
    const el = document.getElementById(`m-${id}`);
    if (!el) return false;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('bg-accent-soft/60');
    window.setTimeout(() => el.classList.remove('bg-accent-soft/60'), 1200);
    return true;
  };
  const jumpTo = (id: string) => {
    if (flash(id)) return;
    // Not drawn yet (older than what's loaded): load back to it, then jump.
    const i = events.findIndex((x) => x.id === id);
    if (i < 0 || i >= start) return;
    setAnchor(events[Math.max(0, i - 5)].id);
    setPendingJump(id);
  };
  const jumpRef = useRef(jumpTo);
  jumpRef.current = jumpTo;

  /** Scroll so the "unread messages" line is near the top (loading older messages if needed). */
  const toUnread = (smooth = false) => {
    if (!unreadMark) return;
    const line = document.getElementById('unread-divider');
    if (line) {
      line.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
      atBottom.current = false;
      unreadJumped.current = unreadMark.id;
      wantUnread.current = false;
      return;
    }
    const i = events.findIndex((x) => x.id === unreadMark.id);
    if (i >= 0 && i < start) setAnchor(events[Math.max(0, i - 5)].id);
  };
  const toUnreadRef = useRef(toUnread);
  toUnreadRef.current = toUnread;
  // Opening a chat stays at the bottom. The "N unread" button jumps to the
  // "unread messages" line; if older messages had to load first, finish the jump here.
  const unreadJumped = useRef<string | null>(null);
  const wantUnread = useRef(false);
  useEffect(() => {
    wantUnread.current = false;
  }, [conv.id]);
  useEffect(() => {
    if (!wantUnread.current || !unreadMark || unreadMark.conv !== conv.id) return;
    const t = window.setTimeout(() => toUnreadRef.current(true), 60);
    return () => window.clearTimeout(t);
  }, [unreadMark, start]); // eslint-disable-line react-hooks/exhaustive-deps
  // I sent something: I've caught up, so the "unread" line goes and the chat stays at the bottom.
  const lastIsMine = events.length > 0 && events[events.length - 1].author === e.me;
  const lastEventId = events[events.length - 1]?.id;
  useEffect(() => {
    if (lastIsMine && unreadMark && lastEventId !== unreadMark.id) {
      setUnreadMark(null);
      setUnreadAbove(false);
    }
  }, [lastEventId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (pendingJump && flash(pendingJump)) setPendingJump(null);
  }, [pendingJump, start]); // eslint-disable-line react-hooks/exhaustive-deps

  // --- header subtitle
  let subtitle: React.ReactNode = '';
  const typing = e.typingIn(conv.id);
  if (typing.length) subtitle = <span className="text-accent">{isGroup ? `${typing.map((u) => e.nameOf(u).split(' ')[0]).join(', ')} typing…` : 'typing…'}</span>;
  else if (isGroup) {
    if (conv.joining) subtitle = 'Waiting to be added';
    else if (group?.valid) {
      const names = [...group.members.keys()].map((u) => (u === e.me ? 'You' : e.nameOf(u).split(' ')[0]));
      subtitle = `${group.members.size} participant${group.members.size === 1 ? '' : 's'} · ${names.slice(0, 6).join(', ')}${names.length > 6 ? '…' : ''}`;
    }
  } else if (self) {
    subtitle = 'Only on this device · never sent anywhere';
  } else if (conv.peerId && e.hereIn(conv.id).length && !locked) {
    // "In this chat" (shown next to it) already says they're online.
    subtitle = '';
  } else if (conv.peerId) {
    const st = e.peerStatus(conv.peerId);
    const route = e.routeOf(conv.peerId);
    subtitle = (
      <span className="inline-flex items-center gap-1.5">
        {st === 'connected' ? 'online' : st === 'connecting' ? 'connecting…' : st === 'online' ? 'online' : st === 'unreachable' ? (
          <span title="They're online, but a connection couldn't be made. Usually one of the networks blocks direct connections.">online · can't connect</span>
        ) : 'offline'}
        {st === 'connected' && route === 'server' && (
          <span className="inline-flex items-center gap-1 text-muted" title="A direct connection isn't possible on this network, so messages are passed on by the Humble server. It doesn't store them.">
            · <Server className="size-3" /> via server
          </span>
        )}
        {st === 'connected' && route === 'relay' && (
          <span className="inline-flex items-center gap-1 text-muted" title="A direct connection wasn't possible, so encrypted data is forwarded by a relay server that can't read it.">
            · <Server className="size-3" /> via relay
          </span>
        )}
      </span>
    );
  }

  const waiting = !isGroup && events.some((x) => x.author === e.me && e.deliveryOf(x) === 'waiting');

  // Search in this chat: matches newest first; the current one is jumped to.
  const term = search?.q.trim().toLowerCase() ?? '';
  const matches = term.length >= 2 ? events.filter((x) => searchableText(e, x).toLowerCase().includes(term)).reverse() : [];
  const hit = search && matches.length ? matches[Math.min(search.i, matches.length - 1)] : null;
  useEffect(() => {
    if (hit) jumpTo(hit.id);
  }, [hit?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const step = (d: 1 | -1) => setSearch((s) => (s && matches.length ? { ...s, i: (s.i + d + matches.length) % matches.length } : s));

  // Unsent messages turn into "Not sent · Retry" after a while: re-check now and then.
  const anyWaiting = events.some((x) => x.author === e.me && e.deliveryOf(x) === 'waiting');
  const [, tick] = useState(0);
  useEffect(() => {
    if (!anyWaiting) return;
    const t = window.setInterval(() => tick((n) => n + 1), 10_000);
    return () => window.clearInterval(t);
  }, [anyWaiting]);

  // Leave selection mode when switching chats.
  useEffect(() => setSelected(null), [conv.id]);
  const toggleSelect = (id: string) =>
    setSelected((cur) => {
      const n = new Set(cur ?? []);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const actions: MessageActions = {
    onSelect: toggleSelect,
    onForward: (ids) => setForwardIds(ids),
    onSpotlight: (ev) => setSpotlightFor(ev),
    canSpotlight: canPost && !self,
  };
  const selectedEvents = selected ? events.filter((x) => selected.has(x.id)) : [];
  const copySelected = () => {
    const lines = selectedEvents.map((x) => {
      const t = x.kind === 'text' ? e.textOf(x) : e.describe(x);
      return selectedEvents.length === 1 ? t : `[${new Date(x.ts).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}] ${x.author === e.me ? e.profile?.name ?? 'You' : e.nameOf(x.author)}: ${t}`;
    });
    void navigator.clipboard?.writeText(lines.join('\n')).then(() => e.toast(`Copied ${selectedEvents.length} message${selectedEvents.length === 1 ? '' : 's'}`, 'success'), () => e.toast("Couldn't copy", 'error'));
    setSelected(null);
  };
  const deleteSelected = () => {
    if (!window.confirm(`Delete ${selectedEvents.length} message${selectedEvents.length === 1 ? '' : 's'} from this device? Others will still have them.`)) return;
    void e.deleteLocal(selectedEvents.map((x) => x.id));
    setSelected(null);
  };
  const lockToggle = () => {
    if (e.hasLock(conv.id)) setDialog('unlock-remove');
    else if (e.settings.chatLock) {
      e.setConvLocked(conv.id, true);
      e.toast('Chat locked. It needs your PIN the next time you open it.', 'success');
    } else setDialog('lock-setup');
  };

  // --- drag & drop files into the chat
  const onDrop = (ev: DragEvent) => {
    ev.preventDefault();
    setDragging(false);
    if (!canPost) return;
    // Dropped files open the preview, where the caption and Send as mode are chosen.
    const files = Array.from(ev.dataTransfer.files);
    if (files.length) setDropped(files);
  };

  return (
    <div
      className={`relative flex h-full min-w-0 flex-col bg-canvas ${conv.background && !locked ? `chat-bg-${conv.background}` : ''}`}
      onDragOver={(ev) => {
        if (canPost && ev.dataTransfer.types.includes('Files')) {
          ev.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(ev) => !ev.currentTarget.contains(ev.relatedTarget as Node) && setDragging(false)}
      onDrop={onDrop}
    >
      {/* Header */}
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-canvas px-2 sm:px-4">
        {onToggleList && (
          <button
            type="button"
            onClick={onToggleList}
            className="rounded-md p-2 text-muted hover:bg-surface hover:text-ink"
            aria-label={listHidden ? 'Show chat list' : 'Hide chat list'}
            title={listHidden ? 'Show chat list' : 'Hide chat list'}
          >
            {listHidden ? <PanelLeftOpen className="size-5" /> : <PanelLeftClose className="size-5" />}
          </button>
        )}
        {showBack && (
          <button type="button" onClick={onBack} className="rounded-md p-2 text-muted hover:bg-surface hover:text-ink" aria-label="Back to chats">
            <ArrowLeft className="size-5" />
          </button>
        )}
        <button type="button" onClick={onInfo} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-1 pl-1.5 pr-2 text-left hover:bg-surface">
          <MoodBadge peer={!isGroup && !self ? conv.peerId : undefined} size="sm">
            <Avatar
              avatar={e.convImage(conv)}
              name={title}
              seed={conv.peerId ?? conv.groupId}
              size={36}
              group={isGroup}
              online={!isGroup && !self && conv.peerId ? e.peerStatus(conv.peerId) !== 'offline' : undefined}
            />
          </MoodBadge>
          <span className="min-w-0">
            <span className="flex min-w-0 items-center gap-1 text-[15px] font-semibold">
              <span className="truncate">{title}</span>
              {!isGroup && !self && conv.peerId && e.isSupporter(conv.peerId) && (
                <span className="shrink-0 text-[13px]" title="Supporter" aria-label="Supporter">
                  ☕
                </span>
              )}
              {!isGroup && !self && verify === 'verified' && <ShieldCheck className="size-4 shrink-0 text-success" aria-label="Verified" />}
            </span>
            <span className="flex min-w-0 items-center gap-1.5 overflow-hidden text-[12.5px] text-muted">
              <span className="truncate">{subtitle}</span>
              {!typing.length && !self && !locked && <HereNow conv={conv.id} isGroup={isGroup} />}
              {/* Phones: the like/dislike counts sit under the name instead of the capsule. */}
              {!isGroup && !self && contact?.state === 'contact' && conv.peerId && <MeterInline peer={conv.peerId} compact className="shrink-0 text-[11.5px] max-[359px]:hidden sm:hidden" />}
            </span>
          </span>
        </button>
        {!isGroup && !self && contact?.state === 'contact' && conv.peerId && <MeterInline peer={conv.peerId} className="hidden sm:inline-flex" />}
        {canCall && (
          <button
            type="button"
            onClick={() => void startCall()}
            disabled={calling}
            className={`rounded-md p-2 hover:bg-surface hover:text-ink disabled:opacity-50 ${inCallHere ? 'text-success' : 'text-muted'}`}
            aria-label={inCallHere ? 'Return to the call' : 'Start a voice call'}
            title={inCallHere ? 'Return to the call' : 'Voice call'}
          >
            <Phone className="size-5" />
          </button>
        )}
        {!isGroup && !self && conv.peerId && canPost && contact?.state === 'contact' && <MoodButton peer={conv.peerId} />}
        {isGroup && e.isAdmin(conv.groupId!) && !group?.deleted && (
          <button type="button" onClick={onInvite} className="hidden rounded-md p-2 text-muted hover:bg-surface hover:text-ink sm:block" aria-label="Invite people" title="Invite people">
            <UserPlus className="size-5" />
          </button>
        )}
        {!locked && (
          <button
            type="button"
            onClick={() => setSearch((s) => (s ? null : { q: '', i: 0 }))}
            className={`hidden rounded-md p-2 hover:bg-surface hover:text-ink sm:block ${search ? 'text-accent' : 'text-muted'}`}
            aria-label="Search in this chat"
            title="Search in this chat"
          >
            <Search className="size-5" />
          </button>
        )}
        <button type="button" onClick={onInfo} className="hidden rounded-md p-2 text-muted hover:bg-surface hover:text-ink sm:block" aria-label={isGroup ? 'Group info' : 'Contact info'} title="Info">
          <Info className="size-5" />
        </button>
        <Menu
          label="Chat options"
          trigger={<EllipsisVertical className="size-5" />}
          items={[
            { label: isGroup ? 'Group info' : 'Contact info', icon: Info, onSelect: onInfo },
            { label: 'Send a virtual hug', icon: Heart, hidden: !twoPerson || !canPost || !!openPromise, onSelect: () => sendGesture('hug') },
            { label: 'Send a virtual slap', icon: Hand, hidden: !twoPerson || !canPost || !!openPromise, onSelect: () => sendGesture('slap') },
            {
              label: !e.petOf(conv.id) ? 'Shared pet' : 'Show pet',
              icon: PawPrint,
              hidden: !twoPerson || !canPost || locked || (!!e.petOf(conv.id) && petView === 'shown'),
              onSelect: () => (e.petOf(conv.id) ? setPetView(conv.id, 'shown') : setDialog('pet')),
            },
            { label: 'Knock knock', icon: DoorOpen, hidden: !twoPerson || !canPost || !!openPromise || locked, onSelect: () => sendGesture('knock') },
            { label: 'Search in chat', icon: Search, hidden: locked, onSelect: () => setSearch({ q: '', i: 0 }) },
            { label: 'Select messages', icon: CheckSquare, hidden: locked || !events.length, onSelect: () => setSelected(new Set()) },
            { label: 'Chat background', icon: Palette, hidden: locked, onSelect: () => setDialog('background') },
            { label: e.hasLock(conv.id) ? 'Remove chat lock' : 'Lock chat', icon: e.hasLock(conv.id) ? LockOpen : Lock, hidden: self, onSelect: lockToggle },
            { label: 'Invite people', icon: UserPlus, onSelect: onInvite, hidden: !activeGroup || !e.isAdmin(conv.groupId!) },
            { label: 'Change group picture', icon: Camera, onSelect: () => setDialog('group-picture'), hidden: !activeGroup },
            { label: conv.pinned ? 'Unpin chat' : 'Pin chat', icon: Pin, onSelect: () => e.updateConv(conv.id, { pinned: !conv.pinned }) },
            {
              label: conv.muted ? (conv.mutedUntil ? `Unmute (muted until ${mutedUntilText(conv.mutedUntil)})` : 'Unmute') : 'Mute…',
              icon: BellOff,
              hidden: self,
              onSelect: () => (conv.muted ? e.updateConv(conv.id, { muted: false }) : setDialog('mute')),
            },
            { label: conv.archived ? 'Unarchive' : 'Archive', icon: Archive, onSelect: () => e.updateConv(conv.id, { archived: !conv.archived }) },
            {
              label: 'Leave group',
              icon: LogOut,
              danger: true,
              hidden: !isGroup || !group?.members.has(e.me) || !!group?.deleted,
              onSelect: () =>
                window.confirm(e.isLastMember(conv.groupId!) ? `You're the last one in "${title}". Leaving deletes the group.` : `Leave "${title}"?`) &&
                void e.leaveGroup(conv.groupId!).catch((err: Error) => e.toast(err.message, 'error')),
            },
            {
              label: 'Block',
              icon: Ban,
              danger: true,
              hidden: isGroup || self || contact?.state === 'blocked',
              onSelect: () => window.confirm(`Block ${title}? They won't be able to connect to you or send you messages.`) && e.blockUser(conv.peerId!),
            },
            {
              label: 'Delete chat history',
              icon: Eraser,
              danger: true,
              // In a group you're in, the only way out is Leave group.
              hidden: activeGroup,
              onSelect: () => window.confirm('Delete all messages in this chat from this device?') && void e.clearHistory(conv.id),
            },
            {
              label: 'Delete chat',
              icon: Trash2,
              danger: true,
              hidden: self || activeGroup,
              onSelect: () => window.confirm(deleteChatPrompt(e, conv, title)) && void e.deleteChat(conv.id).then(onBack),
            },
          ]}
        />
      </div>

      {/* Banners */}
      {contact?.state === 'request' && (
        <div className="flex flex-col gap-3 border-b border-line bg-panel px-4 py-3 sm:flex-row sm:items-center">
          <p className="flex-1 text-sm text-ink-soft">
            <span className="font-semibold">{title}</span> isn't in your contacts. Read receipts are off and files won't download until you accept.
          </p>
          <div className="flex gap-2">
            <Button variant="danger" size="sm" onClick={() => window.confirm(`Block ${title}?`) && e.blockUser(conv.peerId!)}>
              Block
            </Button>
            <Button size="sm" onClick={() => e.acceptRequest(conv.peerId!)}>
              Accept
            </Button>
          </div>
        </div>
      )}
      {contact?.state === 'blocked' && (
        <div className="flex items-center gap-3 border-b border-line bg-panel px-4 py-3">
          <p className="flex-1 text-sm text-ink-soft">You blocked this contact.</p>
          <Button variant="secondary" size="sm" onClick={() => e.unblockUser(conv.peerId!)}>
            Unblock
          </Button>
        </div>
      )}
      {conv.joining && (
        <div className="flex items-start gap-3 border-b border-line bg-panel px-4 py-3">
          {conv.joining.status === 'pending' ? <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-accent" /> : <Ban className="mt-0.5 size-4 shrink-0 text-danger" />}
          <p className="text-sm text-ink-soft">
            {conv.joining.status === 'pending'
              ? 'Your request was sent. You will be added automatically as soon as a group member is online.'
              : `Your request to join was declined${conv.joining.reason ? `: ${conv.joining.reason}` : '.'}`}
          </p>
        </div>
      )}

      {verify === 'changed' && !locked && (
        <div className="flex shrink-0 items-center gap-2 border-b border-line bg-danger-soft px-4 py-1.5 text-[12.5px] text-danger">
          <ShieldAlert className="size-4 shrink-0" />
          <span className="flex-1">{title}'s safety code changed since you verified it. Compare it again in their info before sharing anything sensitive.</span>
          <button type="button" onClick={onInfo} className="font-semibold underline">
            Check
          </button>
        </div>
      )}
      {!locked && <BirthdayBanner conv={conv.id} people={isGroup ? [...(group?.members.keys() ?? [])] : conv.peerId && !self ? [conv.peerId] : []} />}
      {search && !locked && (
        <div className="flex shrink-0 items-center gap-2 border-b border-line bg-panel px-3 py-2 sm:px-4">
          <Search className="size-4 shrink-0 text-muted" />
          <input
            autoFocus
            value={search.q}
            onChange={(ev) => setSearch({ q: ev.target.value, i: 0 })}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter') {
                ev.preventDefault();
                step(ev.shiftKey ? -1 : 1);
              } else if (ev.key === 'Escape') setSearch(null);
            }}
            placeholder="Search in this chat"
            aria-label="Search in this chat"
            className="min-w-0 flex-1 bg-transparent text-sm placeholder:text-muted focus:outline-none"
          />
          <span className="shrink-0 text-[12.5px] tabular-nums text-muted" aria-live="polite">
            {term.length >= 2 ? (matches.length ? `${Math.min(search.i, matches.length - 1) + 1} of ${matches.length}` : 'No results') : ''}
          </span>
          <button type="button" onClick={() => step(1)} disabled={!matches.length} className="rounded-md p-1.5 text-muted hover:bg-surface hover:text-ink disabled:opacity-40" aria-label="Older match" title="Older (Enter)">
            <ChevronUp className="size-4" />
          </button>
          <button type="button" onClick={() => step(-1)} disabled={!matches.length} className="rounded-md p-1.5 text-muted hover:bg-surface hover:text-ink disabled:opacity-40" aria-label="Newer match" title="Newer (Shift+Enter)">
            <ChevronDown className="size-4" />
          </button>
          <button type="button" onClick={() => setSearch(null)} className="rounded-md p-1.5 text-muted hover:bg-surface hover:text-ink" aria-label="Close search">
            <X className="size-4" />
          </button>
        </div>
      )}
      {locked ? (
        <div className="min-h-0 flex-1 overflow-y-auto px-4">
          <UnlockForm onUnlocked={() => e.unlockConv(conv.id)} />
        </div>
      ) : (
        <SpotlightBar conv={conv.id} onJump={jumpTo} />
      )}

      {/* Messages */}
      {!locked && (
      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-2 py-3 sm:px-6">
        <div ref={content}>
          {events.length === 0 && !conv.joining && (
            <div className="mx-auto mt-10 max-w-sm rounded-xl bg-panel/80 px-5 py-4 text-center text-sm text-muted shadow-card">
              {self
                ? 'Your personal space. Keep notes, links, photos and files here. They stay only on this device and are never sent anywhere.'
                : isGroup
                  ? 'No messages yet. Say hello to the group.'
                  : `No messages yet. Messages to ${title} are delivered directly when you're both online.`}
            </div>
          )}
          {start > 0 && (
            <button type="button" onClick={loadOlder} className="mx-auto mb-2 block rounded-full bg-surface px-3 py-1 text-[12px] font-medium text-accent hover:bg-subtle">
              Load older messages
            </button>
          )}
          <MessageList
            events={shown}
            hasOlder={start > 0}
            isGroup={isGroup}
            onReply={setReplyTo}
            onOpenImage={(id) => setViewer(Math.max(0, images.indexOf(id)))}
            onJump={jumpTo}
            actions={actions}
            selected={selected}
            term={term.length >= 2 ? term : ''}
            unread={unreadMark?.conv === conv.id ? unreadMark : null}
          />
        </div>
      </div>
      )}

      {unreadAbove && unreadMark && !locked && (
        <button
          type="button"
          onClick={() => {
            wantUnread.current = true;
            toUnread(true);
          }}
          className="absolute right-4 top-[72px] z-10 flex items-center gap-1.5 rounded-full border border-line bg-panel px-3 py-1.5 text-[12.5px] font-semibold text-accent shadow-pop hover:bg-surface"
        >
          <ArrowUp className="size-3.5" />
          {unreadMark.count} unread
        </button>
      )}
      {showJump && !locked && (
        <button
          type="button"
          onClick={() => {
            const el = scroller.current!;
            el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
          }}
          className="absolute bottom-24 right-4 flex size-10 items-center justify-center rounded-full border border-line bg-panel text-muted shadow-pop hover:text-ink"
          aria-label="Jump to latest message"
        >
          <ArrowDown className="size-5" />
        </button>
      )}

      {!isGroup && !self && conv.peerId && e.peerStatus(conv.peerId) === 'unreachable' && (
        <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 border-t border-line bg-warning-soft px-4 py-1.5 text-center text-[12px] text-ink-soft">
          <span>
            Can't connect to {title} right now. Their network or yours may be blocking direct connections. {waiting ? 'Waiting messages are sent as soon as it works.' : ''}
          </span>
          <button type="button" onClick={() => e.retryPeer(conv.peerId!)} className="font-semibold text-accent hover:underline">
            Try again
          </button>
        </div>
      )}

      {waiting && e.peerStatus(conv.peerId!) === 'offline' && (
        <p className="shrink-0 border-t border-line bg-panel px-4 py-1.5 text-center text-[12px] text-muted">
          {title} is offline. Waiting messages are delivered automatically when you're both online.
        </p>
      )}

      {gesture?.kind === 'hug' && (
        <HugOverlay
          from={title}
          incoming={gesture.incoming}
          onHugBack={gesture.incoming && canPost ? () => void e.sendGesture(conv.id, 'hug') : undefined}
          onClose={() => setGesture(null)}
        />
      )}
      {gesture?.kind === 'slap' && (
        <SlapOverlay
          from={title}
          incoming={gesture.incoming}
          onSlapBack={gesture.incoming && canPost ? () => void e.sendGesture(conv.id, 'slap') : undefined}
          onClose={() => setGesture(null)}
        />
      )}

      {gesture?.kind === 'knock' && (
        <KnockOverlay
          from={title}
          incoming={gesture.incoming}
          sound={e.settings.notificationSound}
          onKnockBack={gesture.incoming && canPost ? () => void e.sendGesture(conv.id, 'knock') : undefined}
          onClose={() => setGesture(null)}
        />
      )}

      {canPost && !locked && !selected && <ScheduledBar conv={conv.id} />}
      {twoPerson && canPost && !locked && !selected && <PetDock conv={conv.id} peerName={title} />}

      {locked ? null : selected ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-panel px-3 py-2.5 sm:px-4">
          <button type="button" onClick={() => setSelected(null)} className="rounded-md p-2 text-muted hover:bg-surface hover:text-ink" aria-label="Cancel selection">
            <X className="size-5" />
          </button>
          <span className="mr-auto text-sm font-medium">{selected.size ? `${selected.size} selected` : 'Tap messages to select'}</span>
          <Button variant="secondary" size="sm" onClick={copySelected} disabled={!selected.size}>
            <Copy />
            <span className="max-[400px]:hidden">Copy</span>
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setForwardIds([...selected])} disabled={!selected.size}>
            <Forward />
            <span className="max-[400px]:hidden">Forward</span>
          </Button>
          <Button variant="danger" size="sm" onClick={deleteSelected} disabled={!selected.size}>
            <Trash2 />
            <span className="max-[400px]:hidden">Delete</span>
          </Button>
        </div>
      ) : canPost && openPromise ? (
        <PromiseBar promise={openPromise} peerName={title} />
      ) : canPost ? (
        <Composer
          convId={conv.id}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          dropped={dropped}
          onDroppedHandled={clearDropped}
          twoPerson={twoPerson}
          onGesture={sendGesture}
        />
      ) : (
        <div className="shrink-0 border-t border-line bg-panel px-4 py-4 text-center text-sm text-muted">
          {conv.joining
            ? 'You can send messages once you have been added.'
            : group?.deleted
              ? 'This group was deleted.'
              : isGroup
                ? "You're no longer a participant in this group."
                : 'Unblock this contact to send messages.'}
        </div>
      )}

      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-accent-soft/80">
          <div className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-accent bg-panel px-8 py-6 text-accent">
            <Upload className="size-7" />
            <p className="text-sm font-semibold">Drop to send</p>
          </div>
        </div>
      )}

      {dialog === 'group-picture' && conv.groupId && <GroupPictureDialog groupId={conv.groupId} onClose={() => setDialog(null)} />}
      {dialog === 'pet' && <AdoptPetDialog conv={conv.id} peerName={title} onClose={() => setDialog(null)} />}
      {dialog === 'mute' && <MuteDialog conv={conv.id} onClose={() => setDialog(null)} />}
      {dialog === 'background' && <BackgroundDialog conv={conv.id} onClose={() => setDialog(null)} />}
      {dialog === 'lock-setup' && (
        <LockSetupDialog
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            e.setConvLocked(conv.id, true);
            e.toast('Chat locked. It needs your PIN the next time you open it.', 'success');
          }}
        />
      )}
      {dialog === 'unlock-remove' && (
        <UnlockDialog
          title="Remove chat lock"
          onClose={() => setDialog(null)}
          onUnlocked={() => {
            setDialog(null);
            e.setConvLocked(conv.id, false);
            e.toast('Chat lock removed', 'success');
          }}
        />
      )}
      {forwardIds && <ForwardDialog ids={forwardIds} onClose={() => setForwardIds(null)} onDone={() => setSelected(null)} />}
      {spotlightFor && <SpotlightDialog event={spotlightFor} onClose={() => setSpotlightFor(null)} />}

      {viewer !== null && images.length > 0 && (
        <ImageViewer
          fileIds={images}
          index={Math.min(viewer, images.length - 1)}
          onIndex={setViewer}
          onClose={() => setViewer(null)}
          isVideo={(id) => videoIds.has(id)}
          title={(id) => sanitizeName(events.find((x) => x.body.fileId === id)?.body.name)}
        />
      )}
    </div>
  );
}

function MessageList({
  events,
  hasOlder,
  isGroup,
  onReply,
  onOpenImage,
  onJump,
  actions,
  selected,
  term,
  unread,
}: {
  term: string;
  unread: { id: string; count: number } | null;
  events: StoredEvent[];
  hasOlder: boolean;
  isGroup: boolean;
  onReply: (e: StoredEvent) => void;
  onOpenImage: (fileId: string) => void;
  onJump: (id: string) => void;
  actions: MessageActions;
  selected: Set<string> | null;
}) {
  const e = useEngine();
  const out: React.ReactNode[] = hasOlder || !e.expiryOn ? [] : [
    <p key="lifetime" className="mx-auto mb-2 mt-1 w-fit rounded-full bg-surface px-3 py-1 text-center text-[12px] text-muted">
      ⏳ Messages disappear 3 days after they're sent
    </p>,
  ];
  let lastDay = '';
  let prev: StoredEvent | null = null;
  // Which messages reply to which (for "2 replies" under a message).
  const replies = new Map<string, string[]>();
  for (const x of events) {
    if (!x.replyTo || x.local.revoked) continue;
    const list = replies.get(x.replyTo) ?? [];
    list.push(x.id);
    replies.set(x.replyTo, list);
  }
  let skip = 0;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (skip > 0) {
      skip--;
      continue;
    }
    const day = new Date(ev.ts).toDateString();
    if (day !== lastDay) {
      lastDay = day;
      prev = null;
      out.push(
        <div key={`d-${day}`} className="my-4 flex items-center gap-3 text-[12px] text-muted">
          <span className="h-px flex-1 bg-line" />
          {dayLabel(ev.ts)}
          <span className="h-px flex-1 bg-line" />
        </div>,
      );
    }
    if (ev.kind === 'op') {
      // The creator's own "create" is shown as a system line too.
      out.push(<SystemMessage key={ev.id} text={e.describeOp(ev)} />);
      prev = null;
      continue;
    }
    if (unread?.id === ev.id) {
      out.push(
        <div key="unread-divider" id="unread-divider" className="my-4 flex scroll-mt-4 items-center gap-3 text-[12px] font-semibold text-accent">
          <span className="h-px flex-1 bg-accent/40" />
          {unread.count} unread message{unread.count === 1 ? '' : 's'}
          <span className="h-px flex-1 bg-accent/40" />
        </div>,
      );
      prev = null;
    }
    const showSender = !prev || prev.author !== ev.author || ev.ts - prev.ts > 5 * 60_000;
    // Photos sent together (one batch) become one album (not while selecting, so each can be picked).
    let album: StoredEvent[] | undefined;
    if (!selected && albumPhoto(ev)) {
      const group = [ev];
      for (let j = i + 1; j < events.length && group.length < 30; j++) {
        const nx = events[j];
        // Same batch: same sender, seconds apart, and no new caption (a caption starts a new album).
        if (!albumPhoto(nx) || nx.author !== ev.author || nx.ts - group[group.length - 1].ts > 15_000 || unread?.id === nx.id || (nx.body as Record<string, unknown>).caption) break;
        if (new Date(nx.ts).toDateString() !== day) break;
        group.push(nx);
      }
      if (group.length > 1) {
        album = group;
        skip = group.length - 1;
      }
    }
    out.push(
      <div key={ev.id} className="rounded-lg transition-colors duration-700">
        <Message
          replyIds={replies.get(ev.id)}
          album={album}
          event={ev}
          showSender={showSender}
          isGroup={isGroup}
          onReply={onReply}
          onOpenImage={onOpenImage}
          onJump={onJump}
          actions={actions}
          selecting={!!selected}
          selected={!!selected?.has(ev.id)}
          term={term}
        />
      </div>,
    );
    prev = album ? album[album.length - 1] : ev;
  }
  return <>{out}</>;
}

/** The words a message can be found by in "Search in chat". */
function searchableText(e: ReturnType<typeof useEngine>, x: StoredEvent): string {
  const b = x.body as Record<string, unknown>;
  if (x.local.revoked || b.viewOnce === true || b.secret === true) return '';
  switch (x.kind) {
    case 'text':
      return e.textOf(x);
    case 'image':
      return String(b.caption ?? '');
    case 'file':
      return b.voice === true ? '' : `${String(b.name ?? '')} ${String(b.caption ?? '')}`;
    case 'poll':
      return [String(b.q ?? ''), ...((b.options as string[]) ?? [])].join(' ');
    case 'location':
      return String(b.label ?? '');
    default:
      return '';
  }
}

/** "🎂 Today is Priya's birthday", with confetti once a day per chat. */
function BirthdayBanner({ conv, people }: { conv: string; people: string[] }) {
  const e = useEngine();
  const today = new Date().toDateString();
  const who = people.filter((u) => e.isBirthday(u));
  const key = `humble.bday.${conv}`;
  useEffect(() => {
    if (!who.length || localStorage.getItem(key) === today) return;
    localStorage.setItem(key, today);
    emitBlast('🎉');
    window.setTimeout(() => emitBlast('🎂'), 900);
  }, [who.length, key, today]);
  if (!who.length) return null;
  const names = who.map((u) => (u === e.me ? 'your' : `${e.nameOf(u).split(' ')[0]}'s`));
  const text = names.length === 1 ? `Today is ${names[0]} birthday` : `Today is ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} birthday`;
  return (
    <div className="flex shrink-0 items-center justify-center gap-2 border-b border-line bg-warning-soft px-4 py-1.5 text-center text-[13px] text-ink-soft">
      <span aria-hidden>🎂</span>
      <span className="font-medium">{text}</span>
      <button type="button" onClick={() => emitBlast('🎉')} className="text-[12.5px] font-semibold text-accent hover:underline">
        Celebrate
      </button>
    </div>
  );
}

/** A normal photo that can join an album (not a sticker, secret, view-once or deleted). */
function albumPhoto(x: StoredEvent): boolean {
  const b = x.body as Record<string, unknown>;
  return x.kind === 'image' && !x.local.revoked && b.sticker !== true && b.viewOnce !== true && b.secret !== true;
}
