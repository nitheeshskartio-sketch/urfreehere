import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { SiteMark } from './Logo';

const BASE: string = import.meta.env.VITE_SIGNALING_URL || '';
const CHECK_MS = 5 * 60 * 1000;

/** Has a newer build been deployed than the one running here? Checked every 5 minutes, on return to the tab, and when back online. */
export function useNewVersion(): boolean {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    if (__APP_BUILD__ === 'dev') return;
    let alive = true;
    const check = () =>
      fetch(`${BASE}/api/site`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((s: { build?: string } | null) => {
          if (alive && s?.build && s.build !== __APP_BUILD__) setStale(true);
        })
        .catch(() => {});
    void check();
    const t = window.setInterval(check, CHECK_MS);
    const onShow = () => document.visibilityState === 'visible' && void check();
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('online', check);
    return () => {
      alive = false;
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('online', check);
    };
  }, []);
  return stale;
}

/**
 * A new version is out: everyone has to refresh (no way to dismiss it).
 * `hold` waits, for example until a voice call ends. Chats, drafts and
 * unsent messages are kept on the device, so nothing is lost.
 */
export function UpdateGate({ hold = false, beforeReload }: { hold?: boolean; beforeReload?: () => Promise<void> | void }) {
  const stale = useNewVersion();
  const [busy, setBusy] = useState(false);
  if (!stale || hold) return null;
  const refresh = async () => {
    setBusy(true);
    try {
      await beforeReload?.();
      // Make the service worker pick up the new files first.
      const reg = await navigator.serviceWorker?.getRegistration();
      await reg?.update().catch(() => {});
    } finally {
      window.location.reload();
    }
  };
  return (
    <div className="fixed inset-0 z-[100] grid place-items-center bg-canvas/90 p-6 backdrop-blur-sm" role="alertdialog" aria-modal="true" aria-labelledby="update-title">
      <div className="w-full max-w-sm rounded-xl border border-line bg-panel p-6 text-center shadow-pop">
        <SiteMark className="mx-auto size-10" />
        <h2 id="update-title" className="mt-3 text-lg font-semibold">
          New version of Humble
        </h2>
        <p className="mt-1.5 text-sm leading-relaxed text-muted">A new version is out. Refresh to keep chatting. Your chats and anything you were typing stay on this device.</p>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={busy}
          autoFocus
          className="mt-5 inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 text-sm font-semibold text-white hover:bg-accent-hover disabled:opacity-70"
        >
          <RefreshCw className={`size-4 ${busy ? 'animate-spin' : ''}`} />
          Refresh now
        </button>
      </div>
    </div>
  );
}
