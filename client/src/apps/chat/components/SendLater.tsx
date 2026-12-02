import { Clock, SendHorizontal, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../../ui/Button';
import { Modal } from '../../../ui/Modal';
import { useEngine } from '../hooks';
import type { ConvId } from '../lib/types';

const pad = (n: number) => String(n).padStart(2, '0');
const toInput = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const whenText = (t: number) => {
  const d = new Date(t);
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `today ${time}`;
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`;
  return d.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};

/** Pick when to send: quick choices or any date and time. */
export function SendLaterDialog({ preview, onPick, onClose }: { preview: string; onPick: (at: number) => void; onClose: () => void }) {
  const now = new Date();
  const at = (h: number, dayOffset = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, h, 0).getTime();
  const quick: [string, number][] = [
    ['In 1 hour', Date.now() + 3_600_000],
    ...(now.getHours() < 20 ? ([['Tonight, 9 pm', at(21)]] as [string, number][]) : []),
    ['Tomorrow, 9 am', at(9, 1)],
  ];
  const [custom, setCustom] = useState(() => toInput(Date.now() + 2 * 3_600_000));
  const customTs = new Date(custom).getTime();
  return (
    <Modal title="Send later" onClose={onClose}>
      <div className="space-y-3 p-4 sm:p-5">
        <p className="line-clamp-2 rounded-md border-l-[3px] border-accent bg-surface px-3 py-1.5 text-[13px] text-ink-soft [overflow-wrap:anywhere]">{preview}</p>
        <div className="space-y-1">
          {quick.map(([label, t]) => (
            <button key={label} type="button" onClick={() => onPick(t)} className="flex w-full items-center justify-between rounded-md px-3 py-2.5 text-left text-sm hover:bg-surface">
              {label}
              <span className="text-[12.5px] text-muted">{whenText(t)}</span>
            </button>
          ))}
        </div>
        <div className="border-t border-line pt-3">
          <p className="mb-2 text-[13px] font-medium text-ink-soft">Pick a date and time</p>
          <div className="flex flex-wrap gap-2">
            <input
              type="datetime-local"
              value={custom}
              min={toInput(Date.now() + 60_000)}
              onChange={(ev) => setCustom(ev.target.value)}
              className="h-10 min-w-0 flex-1 rounded-md border border-line bg-panel px-3 text-sm focus:border-accent focus:outline-none"
              aria-label="Send at"
            />
            <Button onClick={() => onPick(customTs)} disabled={!(customTs > Date.now() + 30_000)}>
              <Clock />
              Schedule
            </Button>
          </div>
        </div>
        <p className="text-[12px] text-muted">It's sent from this device while Humble is open. If it's closed at that time, it goes out as soon as you open it.</p>
      </div>
    </Modal>
  );
}

/** "2 scheduled messages" above the message box, with a list to send now or cancel. */
export function ScheduledBar({ conv }: { conv: ConvId }) {
  const e = useEngine();
  const [open, setOpen] = useState(false);
  const list = e.scheduledIn(conv);
  if (!list.length) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex shrink-0 items-center gap-2 border-t border-line bg-panel px-4 py-1.5 text-left text-[12.5px] text-muted hover:bg-surface"
      >
        <Clock className="size-3.5 text-accent" />
        <span className="flex-1 truncate">
          {list.length === 1 ? `1 scheduled message · ${whenText(list[0].at)}` : `${list.length} scheduled messages · next ${whenText(list[0].at)}`}
        </span>
        <span className="font-semibold text-accent">View</span>
      </button>
      {open && (
        <Modal title="Scheduled messages" onClose={() => setOpen(false)}>
          <div className="space-y-2 p-4 sm:p-5">
            {list.map((m) => (
              <div key={m.id} className="rounded-lg border border-line p-3">
                <p className="flex items-center gap-1.5 text-[12px] font-medium text-accent">
                  <Clock className="size-3.5" />
                  {whenText(m.at)}
                </p>
                <p className="mt-1 line-clamp-3 text-sm [overflow-wrap:anywhere]">{m.text}</p>
                <div className="mt-2 flex justify-end gap-2">
                  <Button size="sm" variant="secondary" onClick={() => void e.cancelScheduled(m.id)}>
                    <Trash2 />
                    Cancel
                  </Button>
                  <Button size="sm" onClick={() => void e.sendScheduledNow(m.id)}>
                    <SendHorizontal />
                    Send now
                  </Button>
                </div>
              </div>
            ))}
            {!list.length && <p className="py-4 text-center text-sm text-muted">Nothing scheduled.</p>}
          </div>
        </Modal>
      )}
    </>
  );
}
