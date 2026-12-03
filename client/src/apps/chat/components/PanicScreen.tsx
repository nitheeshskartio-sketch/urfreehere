import { useEffect, useState } from 'react';
import { SiteMark } from '../../../site/Logo';
import { useEngine } from '../hooks';
import { lockApp } from './AppLock';

/**
 * Panic hide: Ctrl+Shift+L (⌘+Shift+L; with a PIN set it locks the app
 * behind the PIN instead), or triple-click / triple-tap the
 * logo. Every locked chat locks again and a plain screen covers the app.
 * Unlike the idle lock, moving the mouse doesn't bring it back: it takes a
 * deliberate tap or key.
 */
export function PanicScreen() {
  const e = useEngine();
  const [on, setOn] = useState(false);
  useEffect(() => {
    const panic = () => {
      e.relockChats();
      setOn(true);
    };
    const key = (ev: KeyboardEvent) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === 'l') {
        ev.preventDefault();
        // With a PIN set, lock Humble behind it; otherwise cover the screen.
        if (e.settings.chatLock) lockApp();
        else panic();
      }
    };
    window.addEventListener('humble:panic', panic);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('humble:panic', panic);
      window.removeEventListener('keydown', key, true);
    };
  }, [e]);
  useEffect(() => {
    if (!on) return;
    document.title = 'Humble';
  }, [on]);
  if (!on) return null;
  return (
    <button
      type="button"
      autoFocus
      onClick={() => setOn(false)}
      onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && setOn(false)}
      className="fixed inset-0 z-[120] flex flex-col items-center justify-center gap-3 bg-canvas text-muted"
      aria-label="Hidden. Tap to continue"
    >
      <SiteMark className="size-12 opacity-60" />
      <span className="text-[13px]">Tap to continue</span>
    </button>
  );
}
