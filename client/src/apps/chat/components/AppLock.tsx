import { useEffect, useRef, useState } from 'react';
import { useEngine } from '../hooks';
import { UnlockForm } from './ChatExtras';

/** Away this long (another app or tab) and Humble asks for the PIN again. Short, so picking a photo doesn't lock you out. */
const AWAY_MS = 15_000;

/** Locks Humble behind the PIN right now (the 🔒 button, Ctrl+Shift+L). Needs a PIN. */
export function lockApp() {
  window.dispatchEvent(new Event('humble:lock-app'));
}

/**
 * App PIN lock screen. With "Ask for the PIN every time Humble opens" on, it
 * shows when Humble opens and when you come back to it. With any PIN set, the
 * 🔒 button and Ctrl+Shift+L show it too. Nothing of your chats shows until
 * the PIN is entered.
 */
export function AppLock() {
  const e = useEngine();
  const hasPin = !!e.settings.chatLock;
  const auto = hasPin && !!e.settings.appLock;
  const [locked, setLocked] = useState(true);
  const [manual, setManual] = useState(false);
  const hiddenAt = useRef<number | null>(null);
  // Turned on just now (in Settings): don't lock you out on the spot; it asks next time.
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current && auto) setLocked(false);
    mounted.current = true;
  }, [auto]);

  useEffect(() => {
    if (!auto) return;
    const visibility = () => {
      if (document.visibilityState === 'hidden') hiddenAt.current = Date.now();
      else if (hiddenAt.current && Date.now() - hiddenAt.current >= AWAY_MS) setLocked(true);
    };
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, [auto]);

  useEffect(() => {
    const lock = () => {
      if (!e.settings.chatLock) return;
      setManual(true);
      setLocked(true);
    };
    window.addEventListener('humble:lock-app', lock);
    return () => window.removeEventListener('humble:lock-app', lock);
  }, [e]);

  const showing = hasPin && locked && (auto || manual);
  // Locked chats lock again too.
  useEffect(() => {
    if (showing) e.relockChats();
  }, [showing, e]);

  if (!showing) return null;
  return (
    <div className="fixed inset-0 z-[140] grid place-items-center overflow-y-auto bg-canvas p-6" role="dialog" aria-modal="true" aria-label="Humble is locked">
      <UnlockForm
        heading="Humble is locked"
        onUnlocked={() => {
          setLocked(false);
          setManual(false);
        }}
      />
    </div>
  );
}
