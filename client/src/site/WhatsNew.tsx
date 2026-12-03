import { Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { APP_VERSION } from '../version';
import { WHATS_NEW } from './whatsNew';

const KEY = 'humble.seenVersion';

/** After an update: what changed in this version, shown once. New installs skip it. */
export function WhatsNew() {
  const [notes, setNotes] = useState<string[] | null>(null);
  useEffect(() => {
    const seen = localStorage.getItem(KEY);
    localStorage.setItem(KEY, APP_VERSION);
    if (seen && seen !== APP_VERSION && WHATS_NEW[APP_VERSION]) setNotes(WHATS_NEW[APP_VERSION]);
  }, []);
  if (!notes) return null;
  return (
    <Modal
      title={`What's new in Humble v${APP_VERSION}`}
      onClose={() => setNotes(null)}
      footer={
        <div className="flex justify-end">
          <Button onClick={() => setNotes(null)} data-autofocus="">
            <Sparkles />
            Got it
          </Button>
        </div>
      }
    >
      <ul className="space-y-2 p-4 sm:p-5">
        {notes.map((n) => (
          <li key={n} className="text-sm leading-relaxed text-ink-soft">
            {n}
          </li>
        ))}
      </ul>
    </Modal>
  );
}
