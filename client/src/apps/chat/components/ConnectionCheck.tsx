import { CircleAlert, CircleCheck, CircleX, LoaderCircle, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../../ui/Button';
import { useEngine } from '../hooks';
import { notificationPermission } from '../lib/notify';

type Level = 'ok' | 'warn' | 'bad';
interface Result {
  name: string;
  level: Level;
  text: string;
}

const BASE: string = import.meta.env.VITE_SIGNALING_URL || '';

/** Gathers ICE candidates for a few seconds: host (local), srflx (STUN works), relay (TURN works). */
async function iceTypes(servers: RTCIceServer[], policy: RTCIceTransportPolicy): Promise<Set<string>> {
  const found = new Set<string>();
  const pc = new RTCPeerConnection({ iceServers: servers, iceTransportPolicy: policy });
  pc.createDataChannel('check');
  pc.onicecandidate = (ev) => {
    const m = ev.candidate && / typ (\w+)/.exec(ev.candidate.candidate);
    if (m) found.add(m[1]);
  };
  await pc.setLocalDescription(await pc.createOffer());
  await new Promise<void>((resolve) => {
    const t = window.setTimeout(resolve, 5000);
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === 'complete') {
        window.clearTimeout(t);
        resolve();
      }
    };
  });
  pc.close();
  return found;
}

/**
 * "Check my connection": the server, the live connection, direct connections
 * (STUN), the relay (TURN), notifications and the mailbox, each explained in
 * plain words with what to do.
 */
export function ConnectionCheck() {
  const e = useEngine();
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<Result[] | null>(null);

  const run = async () => {
    setRunning(true);
    const out: Result[] = [];
    // 1. Server
    const t0 = performance.now();
    try {
      const res = await fetch(`${BASE}/healthz`, { cache: 'no-store' });
      const ms = Math.round(performance.now() - t0);
      out.push(
        res.ok
          ? { name: 'Humble server', level: ms > 2500 ? 'warn' : 'ok', text: ms > 2500 ? `Reachable, but slow (${ms} ms). It may have just woken up; try again in a minute.` : `Reachable (${ms} ms).` }
          : { name: 'Humble server', level: 'bad', text: `It answered with an error (${res.status}). Try again in a minute.` },
      );
    } catch {
      out.push({ name: 'Humble server', level: 'bad', text: "Can't reach it. Check your internet connection, or the server may be restarting." });
    }
    // 2. Live connection
    const d = e.diagnostics();
    out.push(
      d.net === 'online'
        ? { name: 'Live connection', level: 'ok', text: 'Connected: you can see who is online and send messages.' }
        : d.net === 'replaced'
          ? { name: 'Live connection', level: 'warn', text: 'Humble is open in another tab or window. Use that one, or click "Use here" there.' }
          : { name: 'Live connection', level: 'bad', text: 'Not connected right now. Messages wait until the connection is back.' },
    );
    // 3 + 4. Direct connections and relay
    if (!('RTCPeerConnection' in window)) {
      out.push({ name: 'Direct connections', level: 'bad', text: "This browser can't make direct connections. Messages go through the server instead." });
    } else if (d.ice) {
      try {
        const types = await iceTypes(d.ice.iceServers, 'all');
        out.push(
          types.has('srflx')
            ? { name: 'Direct connections', level: 'ok', text: 'Your network allows direct connections, the fastest way to send messages and files.' }
            : { name: 'Direct connections', level: 'warn', text: "Your network blocks direct connections (common on office, college and some mobile networks). Messages still go through the Humble server; calls may not connect." },
        );
        if (d.ice.turnEnabled) {
          const relay = await iceTypes(d.ice.iceServers, 'relay');
          out.push(
            relay.has('relay')
              ? { name: 'Call relay', level: 'ok', text: 'The relay works, so calls can connect even on strict networks.' }
              : { name: 'Call relay', level: 'warn', text: "The relay couldn't be reached. On strict networks calls may fail; messages are fine." },
          );
        } else {
          out.push({ name: 'Call relay', level: 'warn', text: 'No call relay is set up on this server. On strict networks calls may not connect; messages still work.' });
        }
      } catch {
        out.push({ name: 'Direct connections', level: 'warn', text: "Couldn't test it. Messages still go through the server if needed." });
      }
    } else {
      out.push({ name: 'Direct connections', level: 'warn', text: 'Not tested: connect to the server first.' });
    }
    // 5. Notifications
    const perm = notificationPermission();
    let pushOk = false;
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      pushOk = !!(await reg?.pushManager?.getSubscription());
    } catch {
      pushOk = false;
    }
    out.push(
      perm === 'unsupported'
        ? { name: 'Notifications', level: 'warn', text: "This browser can't show notifications here. On iPhone, add Humble to your Home Screen first." }
        : perm === 'denied'
          ? { name: 'Notifications', level: 'bad', text: "Blocked. Allow notifications for this site in your browser's settings, then turn them on with the bell." }
          : !d.pushWanted || perm !== 'granted'
            ? { name: 'Notifications', level: 'warn', text: 'Off. Turn them on with the bell at the top to hear about new messages.' }
            : pushOk
              ? { name: 'Notifications', level: 'ok', text: "On, also while Humble is closed." }
              : { name: 'Notifications', level: 'warn', text: "On while Humble is open, but not while it's closed. Turn the bell off and on again to fix it." },
    );
    // 6. Mailbox
    const reach = await e.mailboxReachable();
    out.push(
      !d.mailbox
        ? { name: 'Mailbox', level: 'warn', text: "Not ready yet (it needs a secure page and a connection). Until then, messages to you wait until you're both online." }
        : reach
          ? { name: 'Mailbox', level: 'ok', text: "Ready: messages sent while you're away wait for you, locked so only this device can read them." }
          : { name: 'Mailbox', level: 'bad', text: "Couldn't reach your mailbox. Try again when the server is reachable." },
    );
    setResults(out);
    setRunning(false);
  };

  const icon = (l: Level) =>
    l === 'ok' ? <CircleCheck className="size-5 shrink-0 text-success" /> : l === 'warn' ? <CircleAlert className="size-5 shrink-0 text-warning" /> : <CircleX className="size-5 shrink-0 text-danger" />;

  return (
    <div className="space-y-4 p-4 sm:p-5">
      <p className="text-sm leading-relaxed text-ink-soft">
        Something not working, like messages stuck on "connecting" or calls that don't connect? Run the check to see what's wrong and what to do.
      </p>
      <Button onClick={() => void run()} disabled={running}>
        {running ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
        {running ? 'Checking… (about 10 seconds)' : results ? 'Check again' : 'Run check'}
      </Button>
      {results && (
        <ul className="space-y-2">
          {results.map((r) => (
            <li key={r.name} className="flex gap-3 rounded-lg border border-line p-3">
              {icon(r.level)}
              <span>
                <span className="block text-sm font-semibold">{r.name}</span>
                <span className="block text-[13px] leading-relaxed text-ink-soft">{r.text}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
