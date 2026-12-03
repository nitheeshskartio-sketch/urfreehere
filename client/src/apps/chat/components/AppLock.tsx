import { useEffect, useRef, useState } from 'react';
import { useEngine } from '../hooks';
import { UnlockForm } from './ChatExtras';

/** Away this long (another app or tab) and Humble asks for the PIN again. Short, so picking a photo doesn't lock you out. */
const AWAY_MS = 15_000;

/**
 * App PIN: when it's on, Humble asks for the PIN every time it opens, and again
 * when you come back to it. Nothing of your chats shows until it's entered.
 */
export function AppLock() {
  const e = useEngine();
  const on = !!e.settings.appLock && !!e.settings.chatLock;
  const [locked, setLocked] = useState(true);
  const hiddenAt = useRef<number | null>(null);

  useEffect(() => {
    if (!on) return;
    const visibility = () => {
      if (document.visibilityState === 'hidden') hiddenAt.current = Date.now();
      else if (hiddenAt.current && Date.now() - hiddenAt.current >= AWAY_MS) setLocked(true);
    };
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, [on]);

  // Locked chats lock again too.
  useEffect(() => {
    if (on && locked) e.relockChats();
  }, [on, locked, e]);

  if (!on || !locked) return null;
  return (
    <div className="fixed inset-0 z-[140] grid place-items-center overflow-y-auto bg-canvas p-6" role="dialog" aria-modal="true" aria-label="Humble is locked">
      <UnlockForm heading="Humble is locked" onUnlocked={() => setLocked(false)} />
    </div>
  );
}
