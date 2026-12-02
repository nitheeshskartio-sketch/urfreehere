import { BarChart3, Check, Plus, X } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../../ui/Button';
import { Field, Modal, inputClass } from '../../../ui/Modal';
import { Avatar } from '../../../ui/avatar/Avatar';
import { useEngine } from '../hooks';
import { POLL_MAX_OPTION, POLL_MAX_OPTIONS, POLL_MAX_Q } from '../lib/engine';
import type { ConvId, StoredEvent } from '../lib/types';

/** Create a poll in a group: a question, 2–12 options, one or several answers. */
export function CreatePollDialog({ conv, onClose }: { conv: ConvId; onClose: () => void }) {
  const e = useEngine();
  const [q, setQ] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multi, setMulti] = useState(false);
  const filled = options.map((o) => o.trim()).filter(Boolean);
  const dupes = new Set(filled.map((o) => o.toLowerCase())).size !== filled.length;
  const ok = q.trim().length > 0 && filled.length >= 2 && !dupes;
  const setOption = (i: number, v: string) =>
    setOptions((list) => {
      const next = list.map((o, j) => (j === i ? v : o));
      // Typing in the last box adds a new empty one, like WhatsApp.
      if (i === next.length - 1 && v.trim() && next.length < POLL_MAX_OPTIONS) next.push('');
      return next;
    });
  const send = () => {
    if (!ok) return;
    void e.sendPoll(conv, q, filled, multi);
    onClose();
  };
  return (
    <Modal
      title="Create poll"
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={send} disabled={!ok}>
            <BarChart3 />
            Send poll
          </Button>
        </div>
      }
    >
      <div className="space-y-4 p-4 sm:p-5">
        <Field label="Question">
          <input className={inputClass} value={q} onChange={(ev) => setQ(ev.target.value)} maxLength={POLL_MAX_Q} placeholder="Ask something" data-autofocus="" />
        </Field>
        <div>
          <span className="text-[13px] font-medium text-ink-soft">Options</span>
          <div className="mt-1.5 space-y-2">
            {options.map((o, i) => (
              <div key={i} className="flex items-center gap-2">
                <input
                  className={inputClass}
                  value={o}
                  onChange={(ev) => setOption(i, ev.target.value)}
                  maxLength={POLL_MAX_OPTION}
                  placeholder={`Option ${i + 1}`}
                  aria-label={`Option ${i + 1}`}
                  onKeyDown={(ev) => ev.key === 'Enter' && (ev.preventDefault(), ok && send())}
                />
                {options.length > 2 && (
                  <button
                    type="button"
                    onClick={() => setOptions((list) => list.filter((_, j) => j !== i))}
                    className="rounded-md p-2 text-muted hover:bg-surface hover:text-ink"
                    aria-label={`Remove option ${i + 1}`}
                  >
                    <X className="size-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
          {options.length < POLL_MAX_OPTIONS && options.every((o) => o.trim()) && (
            <button type="button" onClick={() => setOptions((l) => [...l, ''])} className="mt-2 inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline">
              <Plus className="size-3.5" />
              Add option
            </button>
          )}
          {dupes && <p className="mt-1.5 text-[12.5px] text-danger">Each option must be different.</p>}
        </div>
        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-line px-3 py-2.5 text-sm">
          Allow multiple answers
          <input type="checkbox" checked={multi} onChange={(ev) => setMulti(ev.target.checked)} className="size-4 accent-[rgb(var(--c-accent))]" />
        </label>
      </div>
    </Modal>
  );
}

/** A poll in the chat: tap an option to vote (tap again to take it back). */
export function PollCard({ event }: { event: StoredEvent }) {
  const e = useEngine();
  const [showVotes, setShowVotes] = useState(false);
  const q = String(event.body.q ?? '');
  const options = (Array.isArray(event.body.options) ? event.body.options : []) as string[];
  const multi = event.body.multi === true;
  const res = e.pollResults(event);
  const max = Math.max(1, ...res.counts);
  return (
    <div className="w-[min(320px,70vw)] max-w-full">
      <p className="chat-text font-semibold [overflow-wrap:anywhere]">{q}</p>
      <p className="chat-meta mt-0.5 text-muted">{multi ? 'Select one or more' : 'Select one'}</p>
      <ul className="mt-2 space-y-2.5">
        {options.map((o, i) => {
          const picked = res.mine.includes(i);
          const voters = res.voters[i];
          return (
            <li key={i}>
              <button
                type="button"
                onClick={() => void e.votePoll(event, i)}
                className="group/opt block w-full text-left"
                aria-pressed={picked}
                aria-label={`${o}: ${res.counts[i]} vote${res.counts[i] === 1 ? '' : 's'}${picked ? ', your vote' : ''}`}
              >
                <span className="flex items-center gap-2.5">
                  <span
                    className={`grid size-5 shrink-0 place-items-center border-2 transition-colors ${multi ? 'rounded-md' : 'rounded-full'} ${
                      picked ? 'border-accent bg-accent text-white' : 'border-line-strong group-hover/opt:border-accent'
                    }`}
                    aria-hidden
                  >
                    {picked && <Check className="size-3" strokeWidth={3} />}
                  </span>
                  <span className="chat-text min-w-0 flex-1 [overflow-wrap:anywhere]">{o}</span>
                  {voters.length > 0 && (
                    <span className="flex -space-x-1.5" aria-hidden>
                      {voters.slice(0, 3).map((u) => (
                        <Avatar key={u} avatar={u === e.me ? e.profile?.avatar : e.profileOf(u)?.avatar} name={u === e.me ? (e.profile?.name ?? '') : e.nameOf(u)} seed={u} size={18} className="rounded-full ring-2 ring-panel" />
                      ))}
                    </span>
                  )}
                  <span className="w-5 shrink-0 text-right text-[12.5px] font-medium tabular-nums text-ink-soft">{res.counts[i]}</span>
                </span>
                <span className="ml-[30px] mt-1.5 block h-1.5 overflow-hidden rounded-full bg-ink/10">
                  <span className="block h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${(res.counts[i] / max) * 100}%` }} />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <div className="-mx-3 -mb-2 mt-3 border-t border-line/70">
        <button type="button" onClick={() => setShowVotes(true)} className="w-full py-2 text-center text-[13.5px] font-semibold text-accent hover:bg-ink/[0.03]">
          View votes{res.total ? ` (${res.total})` : ''}
        </button>
      </div>
      {showVotes && <VotesDialog event={event} onClose={() => setShowVotes(false)} />}
    </div>
  );
}

function VotesDialog({ event, onClose }: { event: StoredEvent; onClose: () => void }) {
  const e = useEngine();
  const options = (Array.isArray(event.body.options) ? event.body.options : []) as string[];
  const res = e.pollResults(event);
  return (
    <Modal title="Poll votes" onClose={onClose}>
      <div className="space-y-4 p-4 sm:p-5">
        <p className="text-[15px] font-semibold [overflow-wrap:anywhere]">{String(event.body.q ?? '')}</p>
        {options.map((o, i) => (
          <div key={i} className="rounded-lg border border-line p-3">
            <p className="flex items-center justify-between gap-3 text-sm font-medium">
              <span className="min-w-0 [overflow-wrap:anywhere]">{o}</span>
              <span className="shrink-0 text-[12.5px] text-muted">
                {res.counts[i]} vote{res.counts[i] === 1 ? '' : 's'}
              </span>
            </p>
            {res.voters[i].length > 0 && (
              <ul className="mt-2 space-y-1.5">
                {res.voters[i].map((u) => (
                  <li key={u} className="flex items-center gap-2">
                    <Avatar avatar={u === e.me ? e.profile?.avatar : e.profileOf(u)?.avatar} name={u === e.me ? (e.profile?.name ?? '') : e.nameOf(u)} seed={u} size={24} />
                    <span className="text-[13px]">{u === e.me ? 'You' : e.nameOf(u)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
        <p className="text-[12px] text-muted">
          {res.total} of {e.participants(event.conv).length} people voted.
        </p>
      </div>
    </Modal>
  );
}
