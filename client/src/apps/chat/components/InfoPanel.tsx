import { Ban, Play, BellOff, Camera, Copy, ShieldAlert, Tag, Crown, EllipsisVertical, FileText, LogOut, Pencil, Server, ShieldCheck, Trash2, UserMinus, UserPlus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatBytes } from '../../../lib/format';
import { Button } from '../../../ui/Button';
import { LinkRow } from './LinkCard';
import { linksIn } from '../lib/links';
import { useEngine, useFileUrl } from '../hooks';
import { MoodSection } from './Mood';
import { ProfileMeter } from './Meter';
import { formatUserId } from '../lib/encoding';
import { MAX_GROUP_MEMBERS } from '../lib/groups';
import { sanitizeName } from '../lib/media';
import type { Conversation, FileBody, LinkPreview, StoredEvent } from '../lib/types';
import { Avatar } from '../../../ui/avatar/Avatar';
import { AvatarPicker } from '../../../ui/avatar/AvatarPicker';
import { Menu } from '../../../ui/Menu';
import { Field, Modal, inputClass } from '../../../ui/Modal';

export function InfoPanel({ conv, onClose, onInvite, onOpenChat }: { conv: Conversation; onClose: () => void; onInvite: () => void; onOpenChat: (id: string) => void }) {
  const e = useEngine();
  const isGroup = conv.type === 'group';
  return (
    <div className="flex h-full flex-col bg-panel">
      <div className="flex h-16 shrink-0 items-center gap-2 border-b border-line px-3">
        <button type="button" onClick={onClose} className="rounded-md p-2 text-muted hover:bg-surface hover:text-ink" aria-label="Close info">
          <X className="size-5" />
        </button>
        <h2 className="text-[15px] font-semibold">{isGroup ? 'Group info' : 'Contact info'}</h2>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {isGroup ? <GroupInfo conv={conv} onInvite={onInvite} onOpenChat={onOpenChat} /> : <ContactInfo conv={conv} />}
        <SharedMedia events={e.eventsOf(conv.id)} />
      </div>
    </div>
  );
}

function Section({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="border-t border-line px-4 py-4">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-[13px] font-semibold text-ink-soft">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function ContactInfo({ conv }: { conv: Conversation }) {
  const e = useEngine();
  const id = conv.peerId!;
  if (e.isSelfChat(conv)) {
    return (
      <div className="flex flex-col items-center px-4 pb-5 pt-6 text-center">
        <Avatar avatar={e.profile?.avatar} name={e.profile?.name ?? ''} seed={id} size={96} />
        <h3 className="mt-3 text-lg font-semibold">{e.convTitle(conv)}</h3>
        {e.isSupporter(e.me) && <p className="mt-1 text-[13px] font-medium text-warning-text">☕ Humble supporter</p>}
        <p className="mt-2 max-w-xs text-sm leading-relaxed text-muted">
          Your personal chat. Everything here is saved only on this device. It isn't sent to anyone, isn't stored on the server, and doesn't notify.
        </p>
        <Button variant="ghost" className="mt-4 text-danger" onClick={() => window.confirm('Delete everything in your personal chat from this device?') && void e.clearHistory(conv.id)}>
          <Trash2 />
          Delete chat history
        </Button>
      </div>
    );
  }
  const p = e.profileOf(id);
  const contact = e.contacts.get(id);
  const st = e.peerStatus(id);
  const route = e.routeOf(id);
  return (
    <>
      <div className="flex flex-col items-center px-4 pb-5 pt-6 text-center">
        <Avatar avatar={p?.avatar} name={e.nameOf(id)} seed={id} size={96} />
        <h3 className="mt-3 flex items-center gap-1.5 text-lg font-semibold">
          {e.nameOf(id)}
          {e.isSupporter(id) && (
            <span className="text-base" title="Supporter: bought Humble a coffee" aria-label="Supporter">
              ☕
            </span>
          )}
        </h3>
        {p?.status && <p className="mt-1 text-sm text-muted">{p.status}</p>}
        {contact?.state === 'contact' && <VerifyRow peer={id} />}
        {p?.birthday && (
          <p className="mt-1 text-[13px] text-muted">
            🎂 {new Date(2000, Number(p.birthday.slice(0, 2)) - 1, Number(p.birthday.slice(3))).toLocaleDateString([], { day: 'numeric', month: 'long' })}
            {e.isBirthday(id) ? ' · today!' : ''}
          </p>
        )}
        {contact?.state === 'contact' && <ProfileMeter peer={id} canTap={e.convs.has(conv.id)} />}
        <p className="mt-2 text-[13px] text-muted">{st === 'connected' ? 'Connected' : st === 'connecting' ? 'Connecting…' : st === 'online' ? 'Online' : st === 'unreachable' ? "Online · can't connect right now" : 'Offline'}</p>
      </div>
      {contact?.state === 'contact' && <MoodSection peer={id} />}
      <Section title="Chat ID">
        <div className="flex items-center justify-between gap-2">
          <code className="font-mono text-sm tracking-wider">{formatUserId(id)}</code>
          <button
            type="button"
            onClick={() => void navigator.clipboard?.writeText(id).then(() => e.toast('Chat ID copied', 'success'))}
            className="rounded-md p-1.5 text-muted hover:bg-surface hover:text-ink"
            aria-label="Copy chat ID"
          >
            <Copy className="size-4" />
          </button>
        </div>
        <p className="mt-2 flex items-start gap-2 text-[12.5px] leading-relaxed text-muted">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-success" />
          The connection is verified against this ID: only the device holding its key can connect as {e.nameOf(id)}.
        </p>
        {st === 'connected' && (
          <p className="mt-2 flex items-start gap-2 text-[12.5px] leading-relaxed text-muted">
            <Server className="mt-0.5 size-4 shrink-0" />
            {route === 'server'
              ? "A direct connection isn't possible on this network, so messages and files are passed on by the Humble server. It doesn't store them. Every message is still signed by its sender and checked here."
              : route === 'relay'
                ? 'Connected through a relay server because a direct path was blocked. The relay forwards encrypted data it cannot read.'
                : 'Connected directly, peer to peer.'}
          </p>
        )}
      </Section>
      <Section title="Privacy">
        {contact?.state === 'blocked' ? (
          <Button variant="secondary" className="w-full" onClick={() => e.unblockUser(id)}>
            Unblock
          </Button>
        ) : (
          <Button variant="danger" className="w-full" onClick={() => window.confirm(`Block ${e.nameOf(id)}?`) && e.blockUser(id)}>
            <Ban />
            Block {e.nameOf(id)}
          </Button>
        )}
        <Button variant="ghost" className="mt-2 w-full text-danger" onClick={() => window.confirm('Delete all messages in this chat from this device?') && void e.clearHistory(conv.id)}>
          <Trash2 />
          Delete chat history
        </Button>
      </Section>
    </>
  );
}

function GroupInfo({ conv, onInvite, onOpenChat }: { conv: Conversation; onInvite: () => void; onOpenChat: (id: string) => void }) {
  const e = useEngine();
  const g = e.group(conv);
  const [editing, setEditing] = useState(false);
  const [picture, setPicture] = useState(false);
  const [tagging, setTagging] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  if (!g?.valid) {
    return (
      <div className="px-4 py-8 text-center text-sm text-muted">
        {conv.joining ? 'Group details appear once you have been added.' : 'Loading group details…'}
      </div>
    );
  }
  const admin = e.isAdmin(g.groupId);
  const member = g.members.has(e.me);
  const members = [...g.members.values()].sort((a, b) => (a.userId === e.me ? -1 : b.userId === e.me ? 1 : a.role === b.role ? e.nameOf(a.userId).localeCompare(e.nameOf(b.userId)) : a.role === 'admin' ? -1 : 1));

  const run = (p: Promise<unknown>) => p.catch((err: Error) => e.toast(err.message, 'error'));

  return (
    <>
      <div className="flex flex-col items-center px-4 pb-5 pt-6 text-center">
        {member && !g.deleted ? (
          <button type="button" onClick={() => setPicture(true)} className="group/pic relative rounded-full" aria-label="Change group picture" title="Change group picture">
            <Avatar avatar={g.image} name={g.name} seed={g.groupId} size={96} group />
            <span className="absolute bottom-0 right-0 grid size-8 place-items-center rounded-full border-2 border-panel bg-accent text-white shadow-card transition-transform group-hover/pic:scale-110">
              <Camera className="size-4" />
            </span>
          </button>
        ) : (
          <Avatar avatar={g.image} name={g.name} seed={g.groupId} size={96} group />
        )}
        <h3 className="mt-3 text-lg font-semibold">{g.name}</h3>
        <p className="mt-1 text-[13px] text-muted">
          Group · {g.members.size} {g.members.size === 1 ? 'participant' : 'participants'}
        </p>
        {g.description && <p className="mt-3 whitespace-pre-wrap text-sm text-ink-soft">{g.description}</p>}
        {g.deleted && <p className="mt-3 rounded-md bg-danger-soft px-3 py-1.5 text-[13px] text-danger">This group was deleted.</p>}
        {member && !g.deleted && (
          <div className="mt-4 flex gap-2">
            {/* Any member can edit the name, description and picture. */}
            <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
              <Pencil />
              Edit
            </Button>
            {admin && (
              <Button variant="secondary" size="sm" onClick={onInvite}>
                <UserPlus />
                Invite
              </Button>
            )}
          </div>
        )}
      </div>

      <Section
        title={`${g.members.size} of ${MAX_GROUP_MEMBERS} participants`}
        action={
          admin && !g.deleted ? (
            <button type="button" onClick={() => setAdding(true)} className="text-[13px] font-medium text-accent hover:underline">
              Add
            </button>
          ) : undefined
        }
      >
        <ul className="-mx-2">
          {members.map((m) => {
            const online = m.userId !== e.me && e.peerStatus(m.userId) !== 'offline';
            return (
              <li key={m.userId} className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-surface">
                <button type="button" className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => m.userId !== e.me && onOpenChat(m.userId)} disabled={m.userId === e.me}>
                  <Avatar avatar={e.profileOf(m.userId)?.avatar} name={e.nameOf(m.userId)} seed={m.userId} size={36} online={m.userId === e.me ? undefined : online} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {m.userId === e.me ? 'You' : e.nameOf(m.userId)}
                      {e.isSupporter(m.userId) && (
                        <span className="ml-1" title="Supporter" aria-label="Supporter">
                          ☕
                        </span>
                      )}
                    </span>
                    <span className="block truncate text-[12px] text-muted">{e.profileOf(m.userId)?.status || formatUserId(m.userId)}</span>
                  </span>
                </button>
                {e.isMemberMuted(conv.id, m.userId) && <BellOff className="size-3.5 shrink-0 text-muted" aria-label="Muted" />}
                {m.tag && <span className="max-w-[110px] truncate rounded-md border border-line px-1.5 py-0.5 text-[11px] font-medium text-ink-soft" title={m.tag}>{m.tag}</span>}
                {m.role === 'admin' && <span className="rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] font-semibold text-accent">Admin</span>}
                {member && !g.deleted && (m.userId !== e.me || admin) && (
                  <Menu
                    label={`Options for ${e.nameOf(m.userId)}`}
                    trigger={<EllipsisVertical className="size-4" />}
                    items={[
                      { label: 'Message', icon: UserPlus, hidden: m.userId === e.me, onSelect: () => onOpenChat(m.userId) },
                      {
                        label: e.isMemberMuted(conv.id, m.userId) ? `Unmute ${e.nameOf(m.userId).split(' ')[0]}` : `Mute ${e.nameOf(m.userId).split(' ')[0]}`,
                        icon: BellOff,
                        hidden: m.userId === e.me,
                        onSelect: () => {
                          const was = e.isMemberMuted(conv.id, m.userId);
                          e.toggleMuteMember(conv.id, m.userId);
                          e.toast(was ? `You'll get notifications from ${e.nameOf(m.userId)} again` : `No more notifications from ${e.nameOf(m.userId)} in this group (unless they @mention you)`);
                        },
                      },
                      { label: m.tag ? 'Change tag…' : 'Add tag…', icon: Tag, hidden: !admin, onSelect: () => setTagging(m.userId) },
                      {
                        label: m.role === 'admin' ? 'Dismiss as admin' : 'Make admin',
                        icon: Crown,
                        hidden: !admin || m.userId === g.createdBy || m.userId === e.me,
                        onSelect: () => void run(e.setRole(g.groupId, m.userId, m.role === 'admin' ? 'member' : 'admin')),
                      },
                      {
                        label: 'Remove from group',
                        icon: UserMinus,
                        danger: true,
                        hidden: !admin || m.userId === g.createdBy || m.userId === e.me,
                        onSelect: () => window.confirm(`Remove ${e.nameOf(m.userId)} from the group?`) && void run(e.removeMember(g.groupId, m.userId)),
                      },
                    ]}
                  />
                )}
              </li>
            );
          })}
        </ul>
      </Section>

      <Section title="Actions">
        <div className="space-y-2">
          {member && !g.deleted && (
            <Button variant="danger" className="w-full" onClick={() =>
                window.confirm(e.isLastMember(g.groupId) ? `You're the last one in "${g.name}". Leaving deletes the group.` : `Leave "${g.name}"?`) && void run(e.leaveGroup(g.groupId))
              }>
              <LogOut />
              Leave group
            </Button>
          )}
          <Button variant="ghost" className="w-full text-danger" onClick={() => window.confirm('Delete all messages in this group from this device?') && void e.clearHistory(conv.id)}>
            Delete chat history
          </Button>
          {(!member || g.deleted) && (
            <Button variant="ghost" className="w-full" onClick={() => void e.forgetConversation(conv.id)}>
              Remove from chat list
            </Button>
          )}
        </div>
      </Section>

      {editing && <EditGroup groupId={g.groupId} onClose={() => setEditing(false)} />}
      {adding && <AddMembers groupId={g.groupId} onClose={() => setAdding(false)} />}
      {picture && <GroupPictureDialog groupId={g.groupId} onClose={() => setPicture(false)} />}
      {tagging && <TagDialog groupId={g.groupId} userId={tagging} onClose={() => setTagging(null)} />}
    </>
  );
}

const TAG_IDEAS = ['Organiser', 'Treasurer', 'Planner', 'Photographer', 'Driver', 'Cook'];

/** Admins give a member a short label, shown next to their name in this group. */
function TagDialog({ groupId, userId, onClose }: { groupId: string; userId: string; onClose: () => void }) {
  const e = useEngine();
  const current = e.groups.get(groupId)?.members.get(userId)?.tag ?? '';
  const [tag, setTag] = useState(current);
  const [busy, setBusy] = useState(false);
  const save = async (value: string) => {
    setBusy(true);
    try {
      await e.setMemberTag(groupId, userId, value);
      onClose();
    } catch (err) {
      e.toast((err as Error).message, 'error');
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Tag for ${userId === e.me ? 'you' : e.nameOf(userId)}`}
      onClose={onClose}
      footer={
        <div className="flex justify-between gap-2">
          {current ? (
            <Button variant="ghost" onClick={() => void save('')} disabled={busy}>
              Remove tag
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={() => void save(tag)} disabled={busy || !tag.trim() || tag.trim() === current}>
              Save
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-3 p-4 sm:p-5">
        <input
          className={inputClass}
          value={tag}
          onChange={(ev) => setTag(ev.target.value)}
          maxLength={24}
          placeholder="e.g. Organiser"
          aria-label="Tag"
          data-autofocus=""
          onKeyDown={(ev) => ev.key === 'Enter' && tag.trim() && void save(tag)}
        />
        <div className="flex flex-wrap gap-1.5">
          {TAG_IDEAS.map((t) => (
            <button key={t} type="button" onClick={() => setTag(t)} className="rounded-full border border-line px-2.5 py-1 text-[12px] text-ink-soft hover:border-accent/50">
              {t}
            </button>
          ))}
        </div>
        <p className="text-[12px] text-muted">Everyone in the group sees it next to the name.</p>
      </div>
    </Modal>
  );
}

/** Just the group picture: upload a photo, pick an illustration or a pattern, or remove it. Any member can. */
export function GroupPictureDialog({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const e = useEngine();
  const g = e.groups.get(groupId);
  const [image, setImage] = useState(g?.image ?? null);
  const [busy, setBusy] = useState(false);
  if (!g) return null;
  const save = async () => {
    if (image === g.image) return onClose();
    setBusy(true);
    try {
      await e.updateGroup(groupId, { image });
      e.toast('Group picture updated', 'success');
      onClose();
    } catch (err) {
      e.toast((err as Error).message, 'error');
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Group picture"
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={busy || image === g.image}>
            Save
          </Button>
        </div>
      }
    >
      <div className="p-4 sm:p-5">
        <AvatarPicker value={image} onChange={setImage} name={g.name} group />
        <p className="mt-3 text-[12.5px] text-muted">Everyone in the group sees the new picture.</p>
      </div>
    </Modal>
  );
}

function EditGroup({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const e = useEngine();
  const g = e.groups.get(groupId)!;
  const [name, setName] = useState(g.name);
  const [description, setDescription] = useState(g.description);
  const [image, setImage] = useState(g.image);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!name.trim()) return;
    setBusy(true);
    const patch: { name?: string; description?: string; image?: string | null } = {};
    if (name.trim() !== g.name) patch.name = name.trim();
    if (description.trim() !== g.description) patch.description = description.trim();
    if (image !== g.image) patch.image = image;
    try {
      if (Object.keys(patch).length) await e.updateGroup(groupId, patch);
      onClose();
    } catch (err) {
      e.toast((err as Error).message, 'error');
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Edit group"
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy || !name.trim()}>
            Save
          </Button>
        </div>
      }
    >
      <div className="space-y-5 p-4 sm:p-5">
        <AvatarPicker value={image} onChange={setImage} name={name} group />
        <Field label="Group name">
          <input className={inputClass} value={name} onChange={(ev) => setName(ev.target.value)} maxLength={80} />
        </Field>
        <Field label="Description">
          <textarea className={`${inputClass} min-h-[90px]`} value={description} onChange={(ev) => setDescription(ev.target.value)} maxLength={500} />
        </Field>
      </div>
    </Modal>
  );
}

export function ContactPicker({ selected, onToggle, exclude }: { selected: Set<string>; onToggle: (id: string) => void; exclude: Set<string> }) {
  const e = useEngine();
  const contacts = [...e.contacts.values()].filter((c) => c.state === 'contact' && !exclude.has(c.userId));
  if (!contacts.length) return <p className="rounded-lg bg-surface px-3 py-4 text-center text-sm text-muted">No contacts yet. You can invite people with a link after creating the group.</p>;
  return (
    <ul className="max-h-[280px] overflow-y-auto rounded-lg border border-line">
      {contacts.map((c) => {
        const ok = e.canAdd(c.userId);
        return (
          <li key={c.userId} className="border-b border-line last:border-0">
            <label className={`flex items-center gap-3 px-3 py-2.5 ${ok ? 'cursor-pointer hover:bg-surface' : 'opacity-60'}`}>
              <input type="checkbox" className="size-4 accent-[rgb(var(--c-accent))]" checked={selected.has(c.userId)} disabled={!ok} onChange={() => onToggle(c.userId)} />
              <Avatar avatar={e.profileOf(c.userId)?.avatar} name={e.nameOf(c.userId)} seed={c.userId} size={32} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{e.nameOf(c.userId)}</span>
                {!ok && <span className="block text-[12px] text-muted">Connect with them once before adding</span>}
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

function AddMembers({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const e = useEngine();
  const g = e.groups.get(groupId)!;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setSelected((s) => (s.has(id) ? new Set([...s].filter((x) => x !== id)) : new Set(s).add(id)));
  return (
    <Modal
      title="Add participants"
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!selected.size}
            onClick={() => {
              void e.addMembers(groupId, [...selected]);
              onClose();
            }}
          >
            Add {selected.size || ''}
          </Button>
        </div>
      }
    >
      <div className="p-4 sm:p-5">
        <ContactPicker selected={selected} onToggle={toggle} exclude={new Set(g.members.keys())} />
      </div>
    </Modal>
  );
}

function SharedMedia({ events }: { events: StoredEvent[] }) {
  const e = useEngine();
  const [tab, setTab] = useState<'media' | 'docs' | 'links'>('media');
  // Secret and view-once items never appear here.
  const visible = events.filter((x) => !x.local.revoked && !x.local.deleted && !x.local.expired && !x.body.viewOnce && !x.body.secret);
  const media = visible.filter((x) => (x.kind === 'image' && !x.body.sticker) || (x.kind === 'file' && x.body.video === true));
  const docs = visible.filter((x) => x.kind === 'file' && x.body.video !== true && x.body.voice !== true);
  // Every link shared in the chat, newest first (each link once).
  const links: { url: string; preview?: LinkPreview; meta: string }[] = [];
  const seen = new Set<string>();
  for (let i = visible.length - 1; i >= 0 && links.length < 100; i--) {
    const x = visible[i];
    if (x.kind !== 'text') continue;
    const attached = x.body.preview as LinkPreview | undefined;
    for (const url of linksIn(String(x.body.text ?? ''))) {
      if (seen.has(url)) continue;
      seen.add(url);
      const when = new Date(x.ts).toLocaleDateString([], { day: 'numeric', month: 'short' });
      links.push({ url, preview: attached && attached.url.replace(/\/$/, '') === url.replace(/\/$/, '') ? attached : undefined, meta: `${x.author === e.me ? 'You' : e.nameOf(x.author)} · ${when}` });
    }
  }
  const label = { media: `${media.some((x) => x.kind === 'file') ? 'Photos & videos' : 'Photos'} (${media.length})`, docs: `Documents (${docs.length})`, links: `Links (${links.length})` };
  return (
    <Section title="Shared media, documents and links">
      <div className="mb-3 flex flex-wrap gap-1">
        {(['media', 'docs', 'links'] as const).map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`rounded-md px-2.5 py-1 text-[13px] font-medium ${tab === t ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface'}`}
          >
            {label[t]}
          </button>
        ))}
      </div>
      {tab === 'links' ? (
        links.length ? (
          <ul className="space-y-0.5">
            {links.map((l) => (
              <LinkRow key={l.url} url={l.url} preview={l.preview} meta={l.meta} />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No links yet.</p>
        )
      ) : tab === 'media' ? (
        media.length ? (
          <div className="grid grid-cols-3 gap-1.5">
            {media.slice(-60).reverse().map((m) => (
              <MediaThumb key={m.id} body={m.body as unknown as FileBody} />
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted">No photos yet.</p>
        )
      ) : docs.length ? (
        <ul className="space-y-1.5">
          {docs.slice(-60).reverse().map((d) => (
            <DocRow key={d.id} body={d.body as unknown as FileBody} />
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No documents yet.</p>
      )}
    </Section>
  );
}

function MediaThumb({ body }: { body: FileBody }) {
  const url = useFileUrl(body.fileId);
  if (body.video) {
    const cover = body.poster ?? body.thumb;
    return (
      <a href={url ?? undefined} download={sanitizeName(body.name)} className="relative block aspect-square overflow-hidden rounded-md bg-black" aria-label={`Download video ${sanitizeName(body.name)}`}>
        {cover && <img src={cover} alt="" className={`size-full object-cover ${body.poster ? '' : 'blur-sm'}`} />}
        <span className="pointer-events-none absolute inset-0 grid place-items-center">
          <span className="grid size-7 place-items-center rounded-full bg-black/55 text-white">
            <Play className="size-3.5 translate-x-px" fill="currentColor" />
          </span>
        </span>
      </a>
    );
  }
  return (
    <a href={url ?? undefined} download={sanitizeName(body.name)} className="block aspect-square overflow-hidden rounded-md bg-subtle" aria-label={`Download ${sanitizeName(body.name)}`}>
      {url ? <img src={url} alt="" className="size-full object-cover" /> : body.thumb ? <img src={body.thumb} alt="" className="size-full object-cover blur-sm" /> : null}
    </a>
  );
}

function DocRow({ body }: { body: FileBody }) {
  const url = useFileUrl(body.fileId);
  const name = sanitizeName(body.name);
  return (
    <li>
      <a href={url ?? undefined} download={name} className={`flex items-center gap-3 rounded-lg px-2 py-2 ${url ? 'hover:bg-surface' : 'pointer-events-none opacity-60'}`}>
        <FileText className="size-5 shrink-0 text-accent" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">{name}</span>
          <span className="block text-[12px] text-muted">{formatBytes(body.size)}{url ? '' : ' · not downloaded'}</span>
        </span>
      </a>
    </li>
  );
}

/** "Verify safety code": compare a code in person; then ✓ Verified (or a warning if it changes). */
function VerifyRow({ peer }: { peer: string }) {
  const e = useEngine();
  const [state, setState] = useState<'none' | 'verified' | 'changed'>('none');
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    void e.verifyState(peer).then(setState);
    void e.safetyCode(peer).then(setCode);
  }, [peer, e, e.version]);
  const groups = code ? code.match(/.{5}/g) ?? [] : [];
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`mt-2 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12.5px] font-medium ${
          state === 'verified' ? 'bg-success-soft text-success' : state === 'changed' ? 'bg-danger-soft text-danger' : 'bg-surface text-ink-soft hover:bg-subtle'
        }`}
      >
        {state === 'changed' ? <ShieldAlert className="size-3.5" /> : <ShieldCheck className="size-3.5" />}
        {state === 'verified' ? 'Verified' : state === 'changed' ? 'Safety code changed' : 'Verify safety code'}
      </button>
      {open && (
        <Modal title="Safety code" onClose={() => setOpen(false)}>
          <div className="space-y-3 p-4 sm:p-5">
            <p className="text-[13px] leading-relaxed text-muted">
              Compare this code with {e.nameOf(peer).split(' ')[0]}'s screen, in person or on a call. If both match, you're really talking to each other and nobody is in between.
            </p>
            <div className="grid grid-cols-4 gap-2 rounded-lg bg-surface p-3 text-center font-mono text-[15px] tracking-wider">
              {groups.map((g, i) => (
                <span key={i}>{g}</span>
              ))}
            </div>
            {state === 'changed' && (
              <p className="rounded-md bg-danger-soft px-3 py-2 text-[12.5px] text-danger">
                The code changed since you verified it (for example they signed in again on a new device). Compare it again before sharing anything sensitive.
              </p>
            )}
            <div className="flex justify-end gap-2">
              {state !== 'none' && (
                <Button variant="secondary" onClick={() => void e.setVerified(peer, false).then(() => setOpen(false))}>
                  Clear verification
                </Button>
              )}
              <Button onClick={() => void e.setVerified(peer, true).then(() => setOpen(false))}>
                <ShieldCheck />
                {state === 'verified' ? 'Still matches' : 'It matches: mark as verified'}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
