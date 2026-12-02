import { Mic, Pause, Play, SendHorizontal, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useEngine, useFileUrl } from '../hooks';
import { fmtSecs } from '../lib/engine';

const MAX_SECONDS = 5 * 60;
const HOLD_MS = 400;

/** The best format this browser can record: Opus in WebM (Chrome, Firefox) or AAC in MP4 (Safari). */
function pickFormat(): { mime: string; ext: 'webm' | 'm4a' | 'ogg' } | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const options = [
    { mime: 'audio/webm;codecs=opus', ext: 'webm' as const },
    { mime: 'audio/webm', ext: 'webm' as const },
    { mime: 'audio/mp4', ext: 'm4a' as const },
    { mime: 'audio/ogg;codecs=opus', ext: 'ogg' as const },
  ];
  return options.find((o) => MediaRecorder.isTypeSupported(o.mime)) ?? null;
}

/**
 * Voice messages: tap the mic to record (then Send or delete), or hold it and
 * let go to send straight away. Stops by itself after 5 minutes.
 */
export function VoiceRecorder({ convId, replyTo, onSent, onActive }: { convId: string; replyTo: string | null; onSent: () => void; onActive: (on: boolean) => void }) {
  const e = useEngine();
  const [recording, setRecording] = useState(false);
  const [secs, setSecs] = useState(0);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const started = useRef(0);
  const pressedAt = useRef(0);
  const sendOnStop = useRef(false);
  const fmt = useRef<ReturnType<typeof pickFormat>>(null);
  const timer = useRef<number>();

  const cleanup = () => {
    window.clearInterval(timer.current);
    rec.current?.stream.getTracks().forEach((t) => t.stop());
    rec.current = null;
    setRecording(false);
    onActive(false);
    setSecs(0);
  };
  useEffect(() => () => {
    sendOnStop.current = false;
    if (rec.current?.state === 'recording') rec.current.stop();
    cleanup();
  }, [convId]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    if (rec.current) return;
    fmt.current = pickFormat();
    if (!fmt.current || !navigator.mediaDevices?.getUserMedia) return e.toast("Voice messages aren't supported in this browser.", 'error');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      return e.toast('Allow the microphone to record a voice message.', 'error');
    }
    const r = new MediaRecorder(stream, { mimeType: fmt.current.mime, audioBitsPerSecond: 32_000 });
    chunks.current = [];
    r.ondataavailable = (ev) => ev.data.size && chunks.current.push(ev.data);
    r.onstop = () => {
      const seconds = (Date.now() - started.current) / 1000;
      const blob = new Blob(chunks.current, { type: fmt.current!.mime.split(';')[0] });
      const send = sendOnStop.current && seconds >= 0.6;
      cleanup();
      if (send) {
        void e.sendVoice(convId, blob, fmt.current!.ext, seconds, replyTo);
        onSent();
      } else if (sendOnStop.current) e.toast('Too short to send. Hold a little longer.');
    };
    rec.current = r;
    r.start(1000);
    started.current = Date.now();
    setRecording(true);
    onActive(true);
    timer.current = window.setInterval(() => {
      const s = (Date.now() - started.current) / 1000;
      setSecs(s);
      if (s >= MAX_SECONDS) stop(true);
    }, 250);
  };

  const stop = (send: boolean) => {
    sendOnStop.current = send;
    if (rec.current?.state === 'recording') rec.current.stop();
    else cleanup();
  };

  if (!recording)
    return (
      <button
        type="button"
        onPointerDown={() => {
          pressedAt.current = Date.now();
          void start();
        }}
        onPointerUp={() => {
          // Held down: send when let go. A quick tap keeps recording until Send.
          if (Date.now() - pressedAt.current >= HOLD_MS) stop(true);
        }}
        onContextMenu={(ev) => ev.preventDefault()}
        className="mb-0.5 touch-none select-none rounded-md p-1.5 text-muted transition-colors hover:bg-subtle hover:text-ink"
        aria-label="Record a voice message (tap, or hold and let go to send)"
        title="Voice message: tap to record, or hold and let go to send"
      >
        <Mic className="size-5" />
      </button>
    );

  return (
    <div className="flex flex-1 items-center gap-2 py-1" role="status" aria-live="polite">
      <button
        type="button"
        onClick={() => stop(false)}
        className="rounded-md p-2 text-danger hover:bg-danger-soft"
        aria-label="Delete recording"
        title="Delete"
      >
        <Trash2 className="size-5" />
      </button>
      <span className="relative flex size-2.5">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-danger opacity-60 motion-reduce:animate-none" />
        <span className="relative inline-flex size-2.5 rounded-full bg-danger" />
      </span>
      <span className="chat-text tabular-nums text-ink-soft">{fmtSecs(secs)}</span>
      <span className="truncate text-[12.5px] text-muted">Recording… {secs > MAX_SECONDS - 30 ? `(stops at ${fmtSecs(MAX_SECONDS)})` : ''}</span>
      <button
        type="button"
        onPointerUp={() => stop(true)}
        className="ml-auto flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-sm font-semibold text-white hover:bg-accent-hover"
        aria-label="Send voice message"
      >
        <SendHorizontal className="size-4" />
        Send
      </button>
    </div>
  );
}

/** A voice message in the chat: play / pause, progress you can tap to seek, and speed. */
export function VoiceNote({ fileId, duration, mine }: { fileId: string; duration?: number; mine: boolean }) {
  const url = useFileUrl(fileId);
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [len, setLen] = useState(duration ?? 0);
  const [rate, setRate] = useState(1);

  useEffect(() => {
    const a = audio.current;
    if (!a) return;
    const time = () => setPos(a.currentTime);
    const meta = () => Number.isFinite(a.duration) && a.duration > 0 && setLen(a.duration);
    const end = () => {
      setPlaying(false);
      setPos(0);
    };
    a.addEventListener('timeupdate', time);
    a.addEventListener('loadedmetadata', meta);
    a.addEventListener('ended', end);
    a.addEventListener('pause', () => setPlaying(false));
    a.addEventListener('play', () => setPlaying(true));
    return () => {
      a.removeEventListener('timeupdate', time);
      a.removeEventListener('loadedmetadata', meta);
      a.removeEventListener('ended', end);
    };
  }, [url]);

  const toggle = () => {
    const a = audio.current;
    if (!a || !url) return;
    // Only one voice message plays at a time.
    document.querySelectorAll('audio[data-voice]').forEach((el) => el !== a && (el as HTMLAudioElement).pause());
    if (a.paused) void a.play().catch(() => {});
    else a.pause();
  };
  const seek = (ev: React.PointerEvent<HTMLDivElement>) => {
    const a = audio.current;
    if (!a || !len) return;
    const r = ev.currentTarget.getBoundingClientRect();
    a.currentTime = Math.min(len, Math.max(0, ((ev.clientX - r.left) / r.width) * len));
  };
  const pct = len ? Math.min(100, (pos / len) * 100) : 0;
  // A simple, fixed "waveform" (bars) that fills as it plays.
  const bars = Array.from({ length: 28 }, (_, i) => 30 + ((i * 37 + fileId.charCodeAt(i % fileId.length) * 13) % 70));

  return (
    <div className="flex w-[min(280px,65vw)] items-center gap-2.5">
      {url && <audio ref={audio} src={url} preload="metadata" data-voice />}
      <button
        type="button"
        onClick={toggle}
        disabled={!url}
        className={`grid size-10 shrink-0 place-items-center rounded-full text-white transition-colors disabled:opacity-40 ${mine ? 'bg-accent hover:bg-accent-hover' : 'bg-accent hover:bg-accent-hover'}`}
        aria-label={playing ? 'Pause voice message' : 'Play voice message'}
      >
        {playing ? <Pause className="size-5" fill="currentColor" /> : <Play className="ml-0.5 size-5" fill="currentColor" />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex h-7 cursor-pointer items-center gap-[2px]" onPointerDown={seek} role="slider" aria-label="Seek" aria-valuemin={0} aria-valuemax={Math.round(len)} aria-valuenow={Math.round(pos)}>
          {bars.map((h, i) => (
            <span key={i} className={`w-[3px] flex-1 rounded-full ${(i / bars.length) * 100 < pct ? 'bg-accent' : 'bg-ink/20'}`} style={{ height: `${h}%` }} />
          ))}
        </div>
        <div className="chat-meta mt-0.5 flex items-center justify-between text-muted">
          <span className="tabular-nums">{playing || pos ? fmtSecs(pos) : fmtSecs(len)}</span>
          <button
            type="button"
            onClick={() => {
              const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
              setRate(next);
              if (audio.current) audio.current.playbackRate = next;
            }}
            className="rounded px-1 font-semibold hover:bg-ink/5"
            aria-label={`Playback speed ${rate}×`}
          >
            {rate}×
          </button>
        </div>
      </div>
    </div>
  );
}
