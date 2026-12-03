import { Bell, BellOff, Lock, MessageSquare, Search, Settings, X } from 'lucide-react';
import { useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { AdminLoginDialog } from '../../../admin/AdminLogin';
import { navigate } from '../../../lib/router';
import { Link } from '../../../site/Link';
import { SiteMark } from '../../../site/Logo';
import { Avatar } from '../../../ui/avatar/Avatar';
import { ThemeToggle } from '../../../ui/ThemeToggle';
import { InstallButton } from '../../../ui/InstallButton';
import { CoffeeButton } from '../../../site/coffee/CoffeeButton';
import { useEngine } from '../hooks';
import { lockApp } from './AppLock';
import { enableDesktopNotifications, notificationPermission } from '../lib/notify';
import { APP_VERSION } from '../../../version';
import type { SeasonInfo } from '../../../site/season';

/** Desktop notifications on / off, next to the coffee button. */
function NotifyBell() {
  const e = useEngine();
  const [busy, setBusy] = useState(false);
  const perm = notificationPermission();
  if (perm === 'unsupported') return null;
  const on = e.settings.desktopNotifications && perm === 'granted';
  const toggle = async () => {
    if (on) {
      await e.updateSettings({ desktopNotifications: false });
      return e.toast('Desktop notifications off');
    }
    if (perm === 'denied') return e.toast("Notifications are blocked. Allow them for this site in your browser's settings.", 'error');
    setBusy(true);
    const r = await enableDesktopNotifications(e);
    setBusy(false);
    if (r === 'denied') e.toast("Notifications are blocked. Allow them in your browser's site settings.", 'error');
    else if (e.settings.desktopNotifications) e.toast('Desktop notifications on', 'success');
  };
  const label = on ? 'Desktop notifications are on. Click to turn off' : perm === 'denied' ? 'Notifications are blocked in this browser' : 'Turn on desktop notifications';
  return (
    <button
      type="button"
      onClick={() => void toggle()}
      disabled={busy}
      className={`relative rounded-md p-2 transition-colors hover:bg-subtle ${on ? 'text-accent' : 'text-muted hover:text-ink'}`}
      aria-label={label}
      aria-pressed={on}
      title={label}
    >
      {on ? <Bell className="size-[18px]" fill="currentColor" /> : <BellOff className="size-[18px]" />}
    </button>
  );
}

/** Lock Humble behind the PIN now (next to the coffee button). */
function LockButton({ onSetup }: { onSetup: () => void }) {
  const e = useEngine();
  const hasPin = !!e.settings.chatLock;
  const label = hasPin ? 'Lock Humble (Ctrl+Shift+L)' : 'Lock Humble: set a PIN first';
  return (
    <button
      type="button"
      onClick={() => {
        if (hasPin) return lockApp();
        e.toast('Set a PIN in Settings → Privacy first, then this button locks Humble.');
        onSetup();
      }}
      className="rounded-md p-2 text-muted transition-colors hover:bg-subtle hover:text-ink"
      aria-label={label}
      title={label}
    >
      <Lock className="size-[18px]" />
    </button>
  );
}

/** Teams-style title bar: product name, search, theme switch and your profile. */
export function TopBar({ query, onQuery, onProfile, season }: { query: string; onQuery: (q: string) => void; onProfile: () => void; season?: SeasonInfo | null }) {
  const e = useEngine();
  const me = e.profile!;
  // Double-click the logo for the admin console; a single click still goes home.
  const [adminOpen, setAdminOpen] = useState(false);
  const clickTimer = useRef<number>();
  const onLogo = (ev: MouseEvent<HTMLAnchorElement>) => {
    if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button !== 0) return;
    ev.preventDefault();
    window.clearTimeout(clickTimer.current);
    // Triple-click / triple-tap: panic hide. Double-click: admin console (after a moment, in case it's a triple).
    if (ev.detail >= 3) return void window.dispatchEvent(new Event('humble:panic'));
    if (ev.detail === 2) {
      clickTimer.current = window.setTimeout(() => setAdminOpen(true), 300);
      return;
    }
    if (ev.detail === 0) return navigate('/chat'); // keyboard
    clickTimer.current = window.setTimeout(() => navigate('/chat'), 280);
  };
  const status = e.net === 'online' ? 'Available' : e.net === 'connecting' ? 'Connecting…' : e.net === 'replaced' ? 'Open in another tab' : 'Offline';
  return (
    <header className="relative flex h-12 shrink-0 items-center gap-3 bg-rail px-3 text-ink">
      {season && <span className="season-strip" aria-hidden />}
      {adminOpen && (
        <AdminLoginDialog
          onClose={() => setAdminOpen(false)}
          onSuccess={() => {
            setAdminOpen(false);
            navigate('/admin');
          }}
        />
      )}
      <a
        href="/chat"
        onClick={onLogo}
        className="flex shrink-0 select-none items-center gap-2 rounded-md md:w-[56px] md:justify-center lg:w-auto"
        aria-label={`Humble, version ${APP_VERSION}`}
        title={`Humble v${APP_VERSION}`}
      >
        <SiteMark className="size-6" />
        <span className="flex flex-col leading-none md:hidden lg:flex">
          <span className="text-[14px] font-semibold">Humble</span>
          <span className="mt-0.5 text-[10px] font-medium tabular-nums text-muted">v{APP_VERSION}</span>
        </span>
      </a>
      {season && (
        <span className="season-greet hidden shrink-0 items-center gap-1.5 rounded-full border border-line px-2.5 py-0.5 text-[12px] text-muted xl:inline-flex" title={season.greeting}>
          <span aria-hidden>{season.emoji}</span>
          {season.greeting}
        </span>
      )}
      <div className="relative mx-auto hidden w-full max-w-[560px] md:block">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" />
        <input
          value={query}
          onChange={(ev) => onQuery(ev.target.value)}
          placeholder="Search chats"
          aria-label="Search chats"
          className="h-8 w-full rounded-md border border-line bg-panel pl-9 pr-8 text-[13px] placeholder:text-muted focus:border-accent focus:outline-none"
        />
        {query && (
          <button type="button" onClick={() => onQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted hover:text-ink" aria-label="Clear search">
            <X className="size-3.5" />
          </button>
        )}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1 md:ml-0">
        <InstallButton compact />
        <NotifyBell />
        <LockButton onSetup={onProfile} />
        <CoffeeButton />
        <ThemeToggle />
        <button type="button" onClick={onProfile} className="rounded-full p-0.5 hover:bg-subtle" aria-label={`Profile and settings (${status})`} title={`${me.name} · ${status}`}>
          <Avatar avatar={me.avatar} name={me.name} seed={e.me} size={30} online={e.net === 'online'} />
        </button>
      </div>
    </header>
  );
}

function RailItem({ href, icon: Icon, label, active, onClick }: { href?: string; icon: typeof MessageSquare; label: string; active?: boolean; onClick?: () => void }) {
  const inner = (
    <>
      {active && <span className="absolute left-0 top-1/2 h-8 w-[3px] -translate-y-1/2 rounded-r bg-accent" aria-hidden="true" />}
      <Icon className={`size-5 ${active ? 'text-accent' : ''}`} strokeWidth={active ? 2.25 : 1.75} />
      <span className="text-[10px] font-medium leading-none">{label}</span>
    </>
  );
  const cls = `relative flex h-14 w-full flex-col items-center justify-center gap-1 transition-colors ${
    active ? 'text-ink' : 'text-rail-fg hover:bg-subtle/60 hover:text-ink'
  }`;
  return href ? (
    <Link href={href} className={cls} aria-current={active ? 'page' : undefined}>
      {inner}
    </Link>
  ) : (
    <button type="button" onClick={onClick} className={cls}>
      {inner}
    </button>
  );
}

/** Teams-style left rail. */
export function AppRail({ onSettings }: { onSettings: () => void }) {
  return (
    <nav className="hidden w-[68px] shrink-0 flex-col bg-rail md:flex" aria-label="Apps">
      <RailItem href="/chat" icon={MessageSquare} label="Chat" active />
      <div className="mt-auto">
        <RailItem icon={Settings} label="Settings" onClick={onSettings} />
      </div>
    </nav>
  );
}

export function Pane({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`min-h-0 overflow-hidden ${className}`}>{children}</div>;
}
