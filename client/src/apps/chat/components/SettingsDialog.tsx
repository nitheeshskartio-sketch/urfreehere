import { Lock, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../../ui/Button';
import { CopyButton } from '../../../ui/CopyButton';
import { useEngine } from '../hooks';
import { LockSetupDialog, UnlockDialog } from './ChatExtras';
import { ConnectionCheck } from './ConnectionCheck';
import { EmojiGrid } from './ExpressionPicker';
import { PALETTES, setThemePreference, themePreference, usePalette, useTheme } from '../../../lib/theme';
import { enableDesktopNotifications, notificationPermission } from '../lib/notify';
import { formatUserId } from '../lib/encoding';
import type { AvatarRef } from '../lib/types';
import { Avatar } from '../../../ui/avatar/Avatar';
import { AvatarPicker } from '../../../ui/avatar/AvatarPicker';
import { userLink } from './Dialogs';
import { Field, Modal, inputClass } from '../../../ui/Modal';
import { LoginCodeBox } from './LoginCode';
import { ShareCard } from '../../../ui/ShareCard';

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 py-2">
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-[12.5px] leading-relaxed text-muted">{hint}</span>
      </span>
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="relative mt-0.5 h-6 w-10 shrink-0 rounded-full bg-line-strong transition-colors after:absolute after:left-0.5 after:top-0.5 after:size-5 after:rounded-full after:bg-panel after:shadow after:transition-transform peer-checked:bg-accent peer-checked:after:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-accent/40" />
    </label>
  );
}

/** Segmented choice, Teams-style. */
function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div>
      <p className="text-sm font-medium">{label}</p>
      <div className="mt-2 inline-flex flex-wrap rounded-md border border-line bg-surface p-0.5" role="radiogroup" aria-label={label}>
        {options.map(([v, l]) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={value === v}
            onClick={() => onChange(v)}
            className={`rounded px-3 py-1.5 text-[13px] font-medium transition-colors ${value === v ? 'bg-accent text-white shadow-card' : 'text-ink-soft hover:bg-subtle'}`}
          >
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

function PalettePicker() {
  const [palette, setPalette] = usePalette();
  return (
    <div>
      <p className="mb-2 text-[13px] font-medium text-ink-soft">Colour theme</p>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        {PALETTES.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => setPalette(p.id)}
            aria-pressed={palette === p.id}
            className={`flex flex-col items-center gap-1.5 rounded-lg border-2 px-2 py-2.5 text-[12.5px] font-medium transition-colors ${
              palette === p.id ? 'border-accent bg-accent-soft text-ink' : 'border-line text-ink-soft hover:border-accent/50'
            }`}
          >
            <span className="flex -space-x-1.5" aria-hidden>
              {p.swatch.map((c, i) => (
                <span key={i} className="size-5 rounded-full border-2 border-panel shadow-sm" style={{ background: c }} />
              ))}
            </span>
            {p.label}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-[12px] text-muted">Works with light and dark mode. Saved on this device.</p>
    </div>
  );
}

/** My 5 quick reactions: tap a slot, then pick an emoji. */
function QuickReactionsPicker() {
  const e = useEngine();
  const current = e.quickReactions().map((r) => r.emoji);
  const [slot, setSlot] = useState<number | null>(null);
  const save = (list: string[]) => void e.updateSettings({ quickReactions: list });
  return (
    <div>
      <p className="mb-2 text-[13px] font-medium text-ink-soft">Quick reactions</p>
      <div className="flex flex-wrap items-center gap-1.5">
        {current.map((em, i) => (
          <button
            key={i}
            type="button"
            onClick={() => setSlot(slot === i ? null : i)}
            aria-pressed={slot === i}
            className={`grid size-11 place-items-center rounded-lg border-2 text-[22px] ${slot === i ? 'border-accent bg-accent-soft' : 'border-line hover:border-accent/50'}`}
            aria-label={`Quick reaction ${i + 1}: ${em}. Tap to change`}
          >
            {em}
          </button>
        ))}
        {e.settings.quickReactions && (
          <button type="button" onClick={() => (save(['👍', '👎', '❤️', '💔', '🖐️']), setSlot(null))} className="ml-1 text-[12.5px] font-medium text-muted hover:text-ink">
            Reset
          </button>
        )}
      </div>
      <p className="mt-1 text-[12px] text-muted">{slot === null ? 'Tap one to change it. 👍 and 👎 still count on the like meter.' : 'Now pick the new emoji below.'}</p>
      {slot !== null && (
        <div className="mt-2 h-[300px] overflow-hidden rounded-lg border border-line">
          <EmojiGrid
            onPick={(em) => {
              const next = [...current];
              const dup = next.indexOf(em);
              if (dup >= 0) next[dup] = next[slot];
              next[slot] = em;
              save(next);
              setSlot(null);
            }}
          />
        </div>
      )}
    </div>
  );
}

function AppearanceSettings() {
  const e = useEngine();
  useTheme(); // re-render when the theme changes elsewhere
  const pref = themePreference();
  const s = e.settings;
  return (
    <div className="space-y-6 p-4 sm:p-5">
      <Choice
        label="Theme"
        value={pref}
        options={[
          ['light', 'Light'],
          ['dark', 'Dark'],
          ['system', 'Same as device'],
        ]}
        onChange={(v) => setThemePreference(v)}
      />
      <PalettePicker />
      <div>
        <Choice
          label="Text size"
          value={s.textSize}
          options={[
            ['xxxs', 'Smallest'],
            ['xxs', 'Tiny'],
            ['xs', 'Extra small'],
            ['sm', 'Small'],
            ['md', 'Medium'],
            ['lg', 'Large'],
            ['xl', 'Extra large'],
          ]}
          onChange={(v) => void e.updateSettings({ textSize: v })}
        />
        {/* Live preview */}
        <div className="mt-3 space-y-1.5 rounded-lg bg-canvas p-3">
          <p className="chat-meta text-muted">
            <span className="font-semibold text-ink-soft">Priya</span> {new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: s.clock === 'auto' ? undefined : s.clock === '12h' })}
          </p>
          <div className="chat-bubble chat-text inline-block rounded-md bg-panel px-3 py-2 shadow-card">This is how your messages will look.</div>
          <div className="flex justify-end">
            <div className="chat-bubble chat-text inline-block rounded-md bg-bubble-own px-3 py-2">Looks good 👍</div>
          </div>
        </div>
      </div>
      <Choice
        label="Message spacing"
        value={s.density}
        options={[
          ['comfortable', 'Comfortable'],
          ['compact', 'Compact'],
        ]}
        onChange={(v) => void e.updateSettings({ density: v })}
      />
      <Choice
        label="Time format"
        value={s.clock}
        options={[
          ['auto', 'Automatic'],
          ['12h', '12-hour'],
          ['24h', '24-hour'],
        ]}
        onChange={(v) => void e.updateSettings({ clock: v })}
      />
      <QuickReactionsPicker />
      <div className="space-y-4 border-t border-line pt-3">
        <Toggle
          checked={s.seasonal}
          onChange={(v) => void e.updateSettings({ seasonal: v })}
          label="Festive decorations"
          hint="Christmas, New Year, Onam and Diwali touches on profile pictures and the top bar, only during the festival."
        />
        <Toggle checked={s.enterToSend} onChange={(v) => void e.updateSettings({ enterToSend: v })} label="Press Enter to send" hint="Use Shift + Enter for a new line." />
      </div>
    </div>
  );
}

function NotificationToggles() {
  const e = useEngine();
  const perm = notificationPermission();
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Toggle
        checked={e.settings.desktopNotifications && perm === 'granted'}
        onChange={async (v) => {
          if (!v) return void e.updateSettings({ desktopNotifications: false });
          setBusy(true);
          const r = await enableDesktopNotifications(e);
          setBusy(false);
          if (r === 'denied') e.toast("Notifications are blocked. Allow them in your browser's site settings.", 'error');
        }}
        label="Desktop notifications"
        hint={
          perm === 'unsupported'
            ? 'Not available here: notifications need a secure (HTTPS) page and a supported browser.'
            : perm === 'denied'
              ? "Blocked in this browser. Allow notifications for this site in your browser's settings."
              : busy
                ? 'Waiting for your browser…'
                : 'Show a notification for new messages while Humble is in the background.'
        }
      />
      <Toggle
        checked={e.settings.notificationPreview}
        onChange={(v) => void e.updateSettings({ notificationPreview: v })}
        label="Show message preview"
        hint="Include the message text in notifications."
      />
      <Toggle
        checked={e.settings.notificationSound}
        onChange={(v) => void e.updateSettings({ notificationSound: v })}
        label="Notification sound"
        hint="Play a short sound when a new message arrives."
      />
    </>
  );
}

/** Chat lock PIN: change it, fingerprint / face, or turn chat lock off (unlocks every chat). */
function ChatLockSettings() {
  const e = useEngine();
  const cfg = e.settings.chatLock;
  const [step, setStep] = useState<null | 'verify-change' | 'change' | 'verify-off' | 'new' | 'verify-app-off'>(null);
  /** Turn on the app PIN once the new PIN is saved. */
  const [appAfterSetup, setAppAfterSetup] = useState(false);
  const lockedCount = [...e.convs.values()].filter((c) => c.locked).length;
  return (
    <div className="rounded-lg border border-line p-3.5">
      <p className="flex items-center gap-2 text-sm font-medium text-ink">
        <Lock className="size-4 text-accent" /> PIN lock
      </p>
      <p className="mt-1 text-[13px] leading-relaxed text-muted">
        {cfg
          ? `${lockedCount} locked chat${lockedCount === 1 ? '' : 's'}${cfg.credId ? ' · fingerprint / face on' : ''}. Lock or unlock a chat from its ⋮ menu.`
          : 'Protect chats with a PIN (and fingerprint / face where your device has it). Lock a chat from its ⋮ menu, or set your PIN now.'}
      </p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {cfg ? (
          <>
            <Button size="sm" variant="secondary" onClick={() => setStep('verify-change')}>
              Change PIN
            </Button>
            <Button size="sm" variant="danger" onClick={() => setStep('verify-off')}>
              Turn off PIN lock
            </Button>
          </>
        ) : (
          <Button size="sm" variant="secondary" onClick={() => setStep('new')}>
            Set PIN
          </Button>
        )}
      </div>
      <div className="mt-3 border-t border-line pt-3">
        <Toggle
          checked={!!e.settings.appLock && !!cfg}
          onChange={(v) => {
            if (v && !cfg) {
              setAppAfterSetup(true);
              setStep('new');
            } else if (!v) setStep('verify-app-off');
            else void e.updateSettings({ appLock: true });
          }}
          label="Ask for the PIN every time Humble opens"
          hint={
            cfg
              ? `${e.settings.appLock ? 'On' : 'Off'}. Humble asks for the PIN when it opens and when you come back to it after a few seconds away. Lock it any time with the 🔒 button at the top or Ctrl+Shift+L.`
              : 'Locks the whole app. Turning this on asks you to set a PIN first.'
          }
        />
      </div>
      {step === 'verify-app-off' && (
        <UnlockDialog
          title="Stop asking for the PIN"
          onClose={() => setStep(null)}
          onUnlocked={() => {
            setStep(null);
            void e.updateSettings({ appLock: false });
            e.toast('Humble no longer asks for the PIN when it opens.', 'success');
          }}
        />
      )}
      {step === 'verify-change' && <UnlockDialog title="Enter your current PIN" onClose={() => setStep(null)} onUnlocked={() => setStep('change')} />}
      {(step === 'change' || step === 'new') && (
        <LockSetupDialog
          title={step === 'new' ? 'Set a chat lock PIN' : 'Set a new PIN'}
          onClose={() => {
            setStep(null);
            setAppAfterSetup(false);
          }}
          onDone={() => {
            setStep(null);
            if (appAfterSetup) void e.updateSettings({ appLock: true });
            setAppAfterSetup(false);
            e.toast('PIN saved', 'success');
          }}
        />
      )}
      {step === 'verify-off' && (
        <UnlockDialog
          title="Turn off PIN lock"
          onClose={() => setStep(null)}
          onUnlocked={() => {
            setStep(null);
            for (const c of e.convs.values()) if (c.locked) e.setConvLocked(c.id, false);
            void e.updateSettings({ chatLock: null, appLock: false });
            e.toast('Chat lock is off. All chats are unlocked and the app PIN is off.', 'success');
          }}
        />
      )}
    </div>
  );
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Birthday: day and month only (no year). Contacts get 🎂 and confetti on the day. */
function BirthdayField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [m, d] = value ? value.split('-').map(Number) : [0, 0];
  const set = (month: number, day: number) => {
    if (!month) return onChange('');
    const dd = Math.min(day || 1, DAYS_IN[month - 1]);
    onChange(`${String(month).padStart(2, '0')}-${String(dd).padStart(2, '0')}`);
  };
  const select = 'h-10 rounded-md border border-line bg-panel px-2 text-sm focus:border-accent focus:outline-none';
  return (
    <Field label="Birthday (optional)">
      <div className="flex flex-wrap items-center gap-2">
        <select className={select} value={d || ''} onChange={(ev) => set(m || 1, Number(ev.target.value))} aria-label="Birthday day" disabled={!m}>
          {!m && <option value="">Day</option>}
          {Array.from({ length: m ? DAYS_IN[m - 1] : 31 }, (_, i) => (
            <option key={i + 1} value={i + 1}>
              {i + 1}
            </option>
          ))}
        </select>
        <select className={select} value={m || ''} onChange={(ev) => set(Number(ev.target.value), d)} aria-label="Birthday month">
          <option value="">Month</option>
          {MONTHS.map((name, i) => (
            <option key={name} value={i + 1}>
              {name}
            </option>
          ))}
        </select>
        {value && (
          <button type="button" onClick={() => onChange('')} className="text-[13px] font-medium text-muted hover:text-ink">
            Remove
          </button>
        )}
      </div>
      <p className="mt-1 text-[12px] text-muted">Only the day and month. Your contacts see 🎂 in their chats with you on the day.</p>
    </Field>
  );
}

export function SettingsDialog({ onClose, onSignOut }: { onClose: () => void; onSignOut: () => void }) {
  const e = useEngine();
  const p = e.profile!;
  const [name, setName] = useState(p.name);
  const [status, setStatus] = useState(p.status);
  const [avatar, setAvatar] = useState<AvatarRef>(p.avatar);
  const [birthday, setBirthday] = useState<string>(p.birthday ?? '');
  const [tab, setTab] = useState<'profile' | 'appearance' | 'notifications' | 'id' | 'login' | 'privacy' | 'connection'>('profile');
  const dirty = name !== p.name || status !== p.status || avatar !== p.avatar || birthday !== (p.birthday ?? '');
  const blocked = [...e.contacts.values()].filter((c) => c.state === 'blocked');

  const save = async () => {
    if (!name.trim()) return;
    await e.updateProfile({ name, status, avatar, birthday: birthday || null });
    e.toast('Profile updated', 'success');
  };

  const wipe = () => {
    const typed = window.prompt('This permanently deletes your identity, contacts, chats and files from this device. Type DELETE to confirm.');
    if (typed === 'DELETE') void e.deleteAllData();
  };

  return (
    <Modal title="Settings" onClose={onClose} wide>
      {/* Tabs wrap onto two rows on phones instead of running off the screen. */}
      <div className="flex flex-wrap gap-x-1 border-b border-line px-2 pt-2 sm:flex-nowrap sm:overflow-x-auto sm:px-3">
        {(
          [
            ['profile', 'Profile'],
            ['appearance', 'Appearance'],
            ['notifications', 'Notifications'],
            ['id', 'Your chat ID'],
            ['login', 'Login code'],
            ['privacy', 'Privacy & data'],
            ['connection', 'Connection'],
          ] as const
        ).map(([t, l]) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-2.5 py-2 text-sm font-medium transition-colors sm:px-3 ${tab === t ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-ink'}`}
          >
            {l}
          </button>
        ))}
      </div>

      {tab === 'profile' && (
        <div className="space-y-5 p-4 sm:p-5">
          {e.isSupporter(e.me) && (
            <p className="flex items-center gap-2 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2.5 text-[13px] leading-relaxed text-warning-text">
              <span className="text-lg">☕</span>
              <span>
                <span className="font-semibold">You're a Humble supporter.</span> Thank you! Others see ☕ next to your name and a gold ring around your picture.
              </span>
            </p>
          )}
          <AvatarPicker value={avatar} onChange={setAvatar} name={name} />
          <Field label="Display name">
            <input className={inputClass} value={name} onChange={(ev) => setName(ev.target.value)} maxLength={60} />
          </Field>
          <Field label="Status">
            <input className={inputClass} value={status} onChange={(ev) => setStatus(ev.target.value)} maxLength={140} placeholder="Optional" />
          </Field>
          <BirthdayField value={birthday} onChange={setBirthday} />
          <div className="flex justify-end">
            <Button onClick={save} disabled={!dirty || !name.trim()}>
              Save profile
            </Button>
          </div>
        </div>
      )}

      {tab === 'appearance' && <AppearanceSettings />}

      {tab === 'connection' && <ConnectionCheck />}

      {tab === 'notifications' && (
        <div className="p-4 sm:p-5">
          <NotificationToggles />
        </div>
      )}

      {tab === 'id' && (
        <div className="space-y-4 p-4 sm:p-5">
          <div className="flex items-center gap-3">
            <Avatar avatar={p.avatar} name={p.name} seed={e.me} size={48} />
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">
                {p.name}
                {e.isSupporter(e.me) && (
                  <span className="ml-1" title="Supporter" aria-label="Supporter">
                    ☕
                  </span>
                )}
              </p>
              <p className="font-mono text-sm tracking-wider text-ink-soft">{formatUserId(e.me)}</p>
            </div>
            <CopyButton text={e.me} size="sm" />
          </div>
          <p className="text-[13px] leading-relaxed text-muted">
            Share your ID, link or QR code with people you want to chat with. Your ID comes from a key created on this device, so nobody else can use it.
          </p>
          <ShareCard link={userLink(e.me)} qrName="my-ur-chat-qr" shareTitle={`Chat with ${p.name} on Humble`} />
        </div>
      )}

      {tab === 'login' && (
        <div className="space-y-4 p-4 sm:p-5">
          {e.identity?.loginCode ? (
            <>
              <p className="text-sm leading-relaxed text-ink-soft">
                Sign in on another device, or after clearing this browser, with <span className="font-medium">I have a login code</span>. Your profile is restored; chats
                stay on the device where they happened.
              </p>
              <LoginCodeBox code={e.identity.loginCode} name={p.name} />
              <p className="text-[13px] text-muted">Keep it private: anyone with this code can sign in as you. Signing in elsewhere ends the session here.</p>
            </>
          ) : (
            <p className="text-sm leading-relaxed text-muted">
              This account was created before login codes existed, so it doesn't have one and can only be used on this device. To use login codes, delete all data under
              Privacy &amp; data and create a new account.
            </p>
          )}
        </div>
      )}

      {tab === 'login' && (
        <div className="border-t border-line px-4 py-4 sm:px-5">
          <p className="text-[13px] font-medium text-ink-soft">Sign out of this device</p>
          <p className="mt-1 text-[13px] text-muted">Removes your chats from this device. Sign back in any time with your login code.</p>
          <Button variant="danger" size="sm" className="mt-3" onClick={onSignOut}>
            Sign out
          </Button>
        </div>
      )}

      {tab === 'privacy' && (
        <div className="space-y-5 p-4 text-sm sm:p-5">
          <ChatLockSettings />
          <Toggle
            checked={!!e.settings.linkPreviews}
            onChange={(v) => void e.updateSettings({ linkPreviews: v })}
            label="Link previews"
            hint="When you type a link, the Humble server reads that page's title and picture and attaches a preview to your message. The server sees the links you preview; the people you send them to don't fetch anything."
          />
          <Toggle
            checked={e.settings.idleLock}
            onChange={(v) => void e.updateSettings({ idleLock: v })}
            label="Lock after 20 seconds of inactivity"
            hint="Blurs Humble behind a lock when you're away. Move or tap to continue."
          />
          {e.accountsEnabled && (
            <Toggle
              checked={e.discoverable}
              onChange={(v) => void e.setDiscoverable(v).catch((err: Error) => e.toast(err.message || "Couldn't change this. Try again.", 'error'))}
              label="Show me in “People on Humble”"
              hint="Other members can find your name and picture in New chat and send you a chat request."
            />
          )}
          <div className="space-y-2 leading-relaxed text-ink-soft">
            <p>
              <span className="font-semibold text-ink">How messages travel.</span> Messages, photos, documents and locations go directly between devices over WebRTC
              connections, which are always encrypted (DTLS). Each connection is checked against the other person's chat ID. When a direct path is blocked, the Humble
              server passes them on without storing them; every message is still signed by its sender and checked on arrival.
            </p>
            <p>
              <span className="font-semibold text-ink">When someone is offline.</span> Your message is locked so only their device can open it (end-to-end
              encrypted) and left in their mailbox on the Humble server, which can't read it. Their app collects it when it opens, and the server deletes it then,
              or after 3 days if it's never collected. Photos, voice messages and files still download directly when you're both online.
            </p>
            {e.expiryOn ? (
              <p>
                <span className="font-semibold text-ink">Messages disappear after 3 days.</span> Messages, photos and files are removed from every device 3 days after
                they're sent. Emoji, like meters and group members stay.
              </p>
            ) : (
              <p>
                <span className="font-semibold text-ink">Messages are kept.</span> Auto-delete after 3 days is switched off for now, so messages stay on your devices.
              </p>
            )}
            <p>
              <span className="font-semibold text-ink">What the server stores.</span> Your account: chat ID, public key, name, status, picture and when you were last
              active, and the IDs of your contacts and groups (so a new device can rebuild your chat list). Accounts are deleted automatically after 7 days without activity.
              The server also sees which chat IDs are online, connection handshakes and group invitation details. It never stores readable messages or files:
              only locked mailbox messages for people who are offline, until they collect them (at most 3 days).
            </p>
            <p>
              <span className="font-semibold text-ink">Where chats are stored.</span> Only on this device, in this browser. Clearing site data or deleting it below removes
              them permanently. There is no backup. Your login code restores your account and profile, not your chats.
            </p>
            <p className="text-[12.5px] text-muted">
              Messages are signed by their author and encrypted in transit, but stored unencrypted on each participant's device. Humble does not yet offer separately
              verified end-to-end encryption with key-safety numbers.
            </p>
          </div>

          <div>
            <p className="text-[13px] font-medium text-ink-soft">Blocked contacts</p>
            {blocked.length ? (
              <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
                {blocked.map((c) => (
                  <li key={c.userId} className="flex items-center gap-3 px-3 py-2">
                    <Avatar avatar={e.profileOf(c.userId)?.avatar} name={e.nameOf(c.userId)} seed={c.userId} size={32} />
                    <span className="min-w-0 flex-1 truncate">{e.nameOf(c.userId)}</span>
                    <Button variant="secondary" size="sm" onClick={() => e.unblockUser(c.userId)}>
                      Unblock
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-muted">Nobody is blocked.</p>
            )}
          </div>

          <div className="rounded-lg border border-danger/20 bg-danger-soft p-4">
            <p className="font-semibold text-danger">Delete all data on this device</p>
            <p className="mt-1 text-[13px] text-ink-soft">Removes your identity, contacts, chats and received files from this browser. This can't be undone.</p>
            <Button variant="danger" className="mt-3" onClick={wipe}>
              <Trash2 />
              Delete everything
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
