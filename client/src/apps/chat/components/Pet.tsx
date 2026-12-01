import { ChevronDown, ChevronUp, Repeat, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal } from '../../../ui/Modal';
import { useEngine } from '../hooks';
import type { PetSignal } from '../lib/engine';
import {
  FEELING_EMOJI,
  FEELING_LABEL,
  FEELINGS,
  FOOD_ART,
  FOOD_LABEL,
  FOODS,
  HEART,
  PET_TYPES,
  PETS,
  petPixels,
  petView,
  setPetView,
  type Eyes,
  type Feeling,
  type Food,
  type Mouth,
  type PetType,
} from '../lib/pet';
import type { ConvId } from '../lib/types';

const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// ------------------------------------------------------------------ sprites

/** A 16 × 16 pet drawn on a canvas and scaled up with crisp pixels. */
export function PixelPet({ type, eyes = 'open', mouth = 'none', tear = false, size = 56 }: { type: PetType; eyes?: Eyes; mouth?: Mouth; tear?: boolean; size?: number | string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, 16, 16);
    for (const [x, y, c] of petPixels(type, eyes, mouth, tear)) {
      ctx.fillStyle = c;
      ctx.fillRect(x, y, 1, 1);
    }
  }, [type, eyes, mouth, tear]);
  return <canvas ref={ref} width={16} height={16} style={{ width: size, height: size, imageRendering: 'pixelated' }} aria-hidden />;
}

function PixelGrid({ rows, pal, px }: { rows: string[]; pal: Record<string, string>; px: number }) {
  return (
    <svg width={rows[0].length * px} height={rows.length * px} viewBox={`0 0 ${rows[0].length} ${rows.length}`} shapeRendering="crispEdges" aria-hidden>
      {rows.flatMap((r, y) => [...r].map((ch, x) => (pal[ch] ? <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill={pal[ch]} /> : null)))}
    </svg>
  );
}

export const FoodSprite = ({ food, px = 3 }: { food: Food; px?: number }) => <PixelGrid rows={FOOD_ART[food].rows} pal={FOOD_ART[food].pal} px={px} />;
const PixelHeart = ({ px = 2, color = '#e8364f' }: { px?: number; color?: string }) => <PixelGrid rows={HEART} pal={{ x: color }} px={px} />;

// ------------------------------------------------------------------ helpers

export function usePetView(conv: ConvId) {
  const [view, setView] = useState(() => petView(conv));
  useEffect(() => {
    setView(petView(conv));
    const on = (ev: Event) => (ev as CustomEvent).detail === conv && setView(petView(conv));
    window.addEventListener('humble:pet-view', on);
    return () => window.removeEventListener('humble:pet-view', on);
  }, [conv]);
  return view;
}

/** Choose (or change) the pet both people share. */
export function PetPicker({ current, onPick }: { current?: PetType; onPick: (t: PetType) => void }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      {PET_TYPES.map((t) => (
        <button
          key={t}
          type="button"
          onClick={() => onPick(t)}
          aria-pressed={current === t}
          className={`flex flex-col items-center gap-1 rounded-lg border-2 px-1 py-2 text-[12px] font-medium transition-colors ${
            current === t ? 'border-accent bg-accent-soft' : 'border-line hover:border-accent/50 hover:bg-surface'
          }`}
        >
          <PixelPet type={t} mouth="smile" eyes="happy" size={44} />
          {PETS[t].name}
        </button>
      ))}
    </div>
  );
}

export function AdoptPetDialog({ conv, peerName, onClose }: { conv: ConvId; peerName: string; onClose: () => void }) {
  const e = useEngine();
  return (
    <Modal title={`A pet for you and ${peerName}`} onClose={onClose}>
      <div className="p-4 sm:p-5">
        <p className="mb-3 text-[13px] leading-relaxed text-muted">
          One little pet you both share in this chat. Feed it, show it how you feel, and play with it: {peerName.split(' ')[0]} sees everything it does.
        </p>
        <PetPicker
          onPick={(t) => {
            setPetView(conv, 'shown');
            void e.setPet(conv, t);
            onClose();
          }}
        />
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ the dock

interface Look {
  eyes: Eyes;
  mouth: Mouth;
  tear?: boolean;
  /** CSS animation class on the pet. */
  anim?: string;
}

type Panel = null | 'food' | 'feel' | 'pick';
const first = (n: string) => n.split(' ')[0];

/**
 * The shared pet, in a small strip above the message box. Everything it does
 * comes from the shared state (pet, hunger, last feeling) or from a live
 * action by either person, so both screens show the same thing.
 */
export function PetDock({ conv, peerName }: { conv: ConvId; peerName: string }) {
  const e = useEngine();
  const view = usePetView(conv);
  const pet = e.petOf(conv);
  const peer = conv.slice(3).split(':').find((u) => u !== e.me) ?? '';
  const full = e.petFullness(conv);

  const stage = useRef<HTMLDivElement>(null);
  const fx = useRef<HTMLDivElement>(null);
  const [x, setX] = useState(0.35); // 0..1 across the stage
  const [walkMs, setWalkMs] = useState(0);
  const [facing, setFacing] = useState<1 | -1>(1);
  const [look, setLook] = useState<Look | null>(null); // null: resting face
  const [food, setFood] = useState<{ kind: Food; x: number; bite: number } | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [asleep, setAsleep] = useState(false);
  const [, tick] = useState(0);
  const busy = useRef(false);
  const timers = useRef<number[]>([]);
  const later = (ms: number, fn: () => void) => timers.current.push(window.setTimeout(fn, ms));
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);

  // The resting face follows the latest shared feeling (for 10 minutes) and hunger.
  const acts = e.petActsOf(conv);
  const lastFeel = [...acts].reverse().find((a) => a.act.a === 'feel' && Date.now() - a.ts < 10 * 60_000);
  const mood = lastFeel?.act.a === 'feel' ? lastFeel.act.e : null;
  const resting: Look =
    mood === 'angry'
      ? { eyes: 'angry', mouth: 'flat' }
      : mood === 'sad' || full < 20
        ? { eyes: 'sad', mouth: 'frown' }
        : mood === 'love' || mood === 'affection' || mood === 'hug' || mood === 'happy'
          ? { eyes: 'open', mouth: 'smile' }
          : { eyes: 'open', mouth: 'none' };
  const face = asleep ? { eyes: 'closed' as Eyes, mouth: 'none' as Mouth, anim: 'pet-breathe' } : (look ?? { ...resting, anim: 'pet-bob' });

  // ---- particles
  const particle = useCallback((what: string, opts: { dx?: number; rise?: number; ms?: number; delay?: number } = {}) => {
    const box = fx.current;
    if (!box || reduceMotion()) return;
    const el = document.createElement('span');
    el.className = 'pointer-events-none absolute left-1/2 top-0 select-none text-[13px] font-bold leading-none';
    // 'heart' is our own pixel heart (a fixed SVG string); anything else is plain text.
    if (what === 'heart') el.innerHTML = HEART_SVG;
    else el.textContent = what;
    box.appendChild(el);
    const dx = opts.dx ?? (Math.random() * 40 - 20);
    el.animate(
      [
        { transform: 'translate(-50%, 0) scale(0.6)', opacity: 0 },
        { transform: `translate(calc(-50% + ${dx * 0.5}px), -${(opts.rise ?? 34) * 0.5}px) scale(1.1)`, opacity: 1, offset: 0.3 },
        { transform: `translate(calc(-50% + ${dx}px), -${opts.rise ?? 34}px) scale(0.9)`, opacity: 0 },
      ],
      { duration: opts.ms ?? 1300, delay: opts.delay ?? 0, easing: 'ease-out', fill: 'both' },
    ).finished.then(() => el.remove(), () => el.remove());
  }, []);
  const hearts = (n: number, spread = 1) => {
    for (let i = 0; i < n; i++) particle('heart', { dx: (Math.random() * 60 - 30) * spread, rise: 30 + Math.random() * 30 * spread, delay: i * 120 });
  };

  /** Plays a short sequence of faces, then goes back to resting. */
  const perform = (steps: (Look & { ms: number; then?: () => void })[], after?: () => void) => {
    busy.current = true;
    setAsleep(false);
    let t = 0;
    for (const s of steps) {
      later(t, () => {
        setLook({ eyes: s.eyes, mouth: s.mouth, tear: s.tear, anim: s.anim });
        s.then?.();
      });
      t += s.ms;
    }
    later(t, () => {
      setLook(null);
      busy.current = false;
      after?.();
    });
  };

  const showLabel = (text: string) => {
    setLabel(text);
    later(2600, () => setLabel((cur) => (cur === text ? null : cur)));
  };

  const walkTo = (to: number, then?: () => void) => {
    const nx = Math.min(0.92, Math.max(0.04, to));
    const ms = Math.min(2200, Math.max(500, Math.abs(nx - x) * 4200));
    setFacing(nx >= x ? 1 : -1);
    setWalkMs(ms);
    setX(nx);
    setLook({ ...resting, anim: 'pet-walk' });
    later(ms, () => {
      setLook(null);
      then?.();
    });
  };

  // ---- reactions to shared actions (mine and theirs)
  const react = (sig: PetSignal) => {
    const who = sig.author === e.me ? 'You' : first(peerName);
    if (sig.kind === 'pet') {
      showLabel(`${who} chose ${PETS[sig.body.type as PetType].name.toLowerCase()}`);
      perform([
        { eyes: 'surprised', mouth: 'open', anim: 'pet-poof', ms: 600 },
        { eyes: 'happy', mouth: 'smile', anim: 'pet-jump', ms: 900, then: () => hearts(3) },
      ]);
      return;
    }
    const act = sig.body as { a: string; f?: Food; e?: Feeling };
    if (act.a === 'feed' && act.f) {
      const f = act.f;
      const fx0 = Math.random() < 0.5 ? Math.max(0.08, x - 0.3) : Math.min(0.88, x + 0.3);
      showLabel(`${who} gave ${FOOD_LABEL[f].toLowerCase()}`);
      busy.current = true;
      setAsleep(false);
      setFood({ kind: f, x: fx0, bite: 0 });
      walkTo(fx0 - 0.06 * (fx0 > x ? 1 : -1), () => {
        const chew = Array.from({ length: 6 }, (_, i) => ({ eyes: 'happy' as Eyes, mouth: (i % 2 ? 'flat' : 'open') as Mouth, anim: 'pet-chew', ms: 220, then: () => setFood((cur) => (cur ? { ...cur, bite: Math.min(3, Math.floor(i / 2) + 1) } : cur)) }));
        const fav = pet && PETS[pet.type].likes.includes(f);
        // Fed by both of you recently: a happy dance.
        const both = acts.some((a) => a.act.a === 'feed' && a.author !== sig.author && sig.ts - a.ts < 10 * 60_000 && sig.ts > a.ts);
        perform(
          [
            ...chew,
            {
              eyes: fav || both ? 'love' : 'happy',
              mouth: 'smile',
              anim: both ? 'pet-dance' : 'pet-jump',
              ms: both ? 1600 : 1000,
              then: () => {
                setFood(null);
                if (fav || both) hearts(both ? 6 : 4);
                if (both) showLabel('Fed by both of you 💛');
              },
            },
          ],
        );
      });
      return;
    }
    if (act.a === 'play') {
      showLabel(`${who} played`);
      const moves = ['pet-spin', 'pet-jump', 'pet-roll', 'pet-wiggle'];
      perform([{ eyes: 'happy', mouth: 'smile', anim: moves[Math.floor(Math.random() * moves.length)], ms: 1000 }, { eyes: 'happy', mouth: 'open', anim: 'pet-jump', ms: 700 }]);
      return;
    }
    if (act.a === 'feel' && act.e) {
      const f = act.e;
      showLabel(`${who} ${FEELING_EMOJI[f]}`);
      // Both of you showed love within a minute: a shared-love moment.
      const sharedLove =
        (f === 'love' || f === 'affection') &&
        acts.some((a) => a.author !== sig.author && a.act.a === 'feel' && (a.act.e === 'love' || a.act.e === 'affection') && Math.abs(sig.ts - a.ts) < 60_000);
      if (sharedLove) {
        perform([
          { eyes: 'love', mouth: 'smile', anim: 'pet-dance', ms: 2400, then: () => hearts(12, 1.6) },
          { eyes: 'happy', mouth: 'smile', anim: 'pet-bob', ms: 600 },
        ]);
        later(400, () => showLabel('💞 Loved by both of you'));
        return;
      }
      switch (f) {
        case 'love':
          perform([{ eyes: 'love', mouth: 'smile', anim: 'pet-jump', ms: 1800, then: () => hearts(5) }]);
          break;
        case 'happy':
          perform([
            { eyes: 'happy', mouth: 'smile', anim: 'pet-jump', ms: 800 },
            { eyes: 'happy', mouth: 'open', anim: 'pet-jump', ms: 800 },
          ]);
          break;
        case 'sad':
          perform([{ eyes: 'sad', mouth: 'frown', tear: true, anim: 'pet-droop', ms: 2400, then: () => particle('💧', { dx: -8, rise: -10, ms: 1400 }) }]);
          break;
        case 'angry':
          perform([{ eyes: 'angry', mouth: 'frown', anim: 'pet-shake', ms: 1800, then: () => particle('💢', { dx: 16, rise: 26 }) }]);
          break;
        case 'affection':
          perform([{ eyes: 'happy', mouth: 'smile', anim: 'pet-sway', ms: 2200, then: () => hearts(4) }]);
          break;
        case 'sleepy':
          perform(
            [
              { eyes: 'closed', mouth: 'open', anim: 'pet-yawn', ms: 1300 },
              { eyes: 'closed', mouth: 'none', anim: 'pet-breathe', ms: 400 },
            ],
            () => setAsleep(true),
          );
          break;
        case 'surprised':
          perform([{ eyes: 'surprised', mouth: 'open', anim: 'pet-jump-high', ms: 1400, then: () => particle('!', { dx: 0, rise: 30 }) }]);
          break;
        case 'hug':
          perform([{ eyes: 'happy', mouth: 'smile', anim: 'pet-squeeze', ms: 1800, then: () => hearts(3, 0.6) }]);
          break;
      }
    }
  };
  const reactRef = useRef(react);
  reactRef.current = react;
  useEffect(() => {
    const on = (ev: Event) => {
      const sig = (ev as CustomEvent<PetSignal>).detail;
      if (sig.conv === conv) reactRef.current(sig);
    };
    window.addEventListener('humble:pet', on);
    return () => window.removeEventListener('humble:pet', on);
  }, [conv]);

  // The sleepy feeling lasts: it stays asleep until someone interacts.
  useEffect(() => setAsleep(mood === 'sleepy'), [mood, lastFeel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- idle life: blink, look around, walk a little, sit; snooze when nothing happens
  const idle = () => {
        if (!busy.current && !asleep && document.visibilityState === 'visible') {
          const r = Math.random();
          const together = acts.some((a) => a.author === e.me && Date.now() - a.ts < 3_600_000) && acts.some((a) => a.author === peer && Date.now() - a.ts < 3_600_000);
          if (r < 0.3) perform([{ eyes: 'closed', mouth: resting.mouth, ms: 160 }]);
          else if (r < 0.48) setFacing((f) => (f === 1 ? -1 : 1));
          else if (r < 0.72) walkTo(Math.random());
          else if (r < 0.82) perform([{ eyes: resting.eyes, mouth: resting.mouth, anim: 'pet-sit', ms: 2200 }]);
          else if (together && r < 0.92) perform([{ eyes: 'happy', mouth: 'smile', anim: 'pet-sway', ms: 1400, then: () => hearts(1) }]);
          else if (full < 25 && r >= 0.92) {
            perform([{ eyes: 'sad', mouth: 'open', ms: 1200 }]);
            showLabel('Hungry…');
          }
        }
  };
  const idleRef = useRef(idle);
  idleRef.current = idle;
  useEffect(() => {
    if (!pet || view !== 'shown') return;
    let t: number;
    const loop = () => {
      t = window.setTimeout(() => {
        idleRef.current();
        loop();
      }, 2600 + Math.random() * 3600);
    };
    loop();
    return () => window.clearTimeout(t);
  }, [!!pet, view]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep hunger and cooldowns fresh.
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 15_000);
    return () => window.clearInterval(t);
  }, []);

  if (!pet || view === 'hidden') return null;

  const send = (a: Parameters<typeof e.petAct>[1]) => {
    setPanel(null);
    void e.petAct(conv, a);
  };
  const tap = () => {
    // Just for you: a little reaction when you tap it.
    if (busy.current) return;
    if (asleep) {
      setAsleep(false);
      perform([{ eyes: 'surprised', mouth: 'open', anim: 'pet-jump', ms: 700 }]);
      return;
    }
    const pick = Math.floor(Math.random() * 5);
    if (pick === 0) perform([{ eyes: 'happy', mouth: 'smile', anim: 'pet-jump', ms: 800 }]);
    else if (pick === 1) perform([{ eyes: 'love', mouth: 'smile', anim: 'pet-sway', ms: 1200, then: () => hearts(2) }]);
    else if (pick === 2) perform([{ eyes: 'happy', mouth: 'open', anim: 'pet-spin', ms: 900 }]);
    else if (pick === 3) perform([{ eyes: 'surprised', mouth: 'open', anim: 'pet-wiggle', ms: 800, then: () => particle('!', { dx: 0 }) }]);
    else perform([{ eyes: 'closed', mouth: 'smile', anim: 'pet-squeeze', ms: 900, then: () => particle('♪', { dx: 14 }) }]);
  };

  const art = PETS[pet.type];
  const hungerColor = full < 25 ? 'bg-danger' : full < 55 ? 'bg-warning' : 'bg-success';
  const feedWait = e.petWait(conv, 'feed');

  if (view === 'min') {
    return (
      <div className="flex shrink-0 items-center gap-2 border-t border-line bg-panel px-3 py-1">
        <PixelPet type={pet.type} eyes={face.eyes} mouth={face.mouth} size={24} />
        <span className="text-[12.5px] font-medium">{art.name}</span>
        <HungerBar full={full} color={hungerColor} />
        <button type="button" onClick={() => setPetView(conv, 'shown')} className="ml-auto rounded-md p-1.5 text-muted hover:bg-surface hover:text-ink" aria-label="Show pet" title="Show pet">
          <ChevronUp className="size-4" />
        </button>
        <button type="button" onClick={() => setPetView(conv, 'hidden')} className="rounded-md p-1.5 text-muted hover:bg-surface hover:text-ink" aria-label="Hide pet" title="Hide pet (only for you)">
          <X className="size-4" />
        </button>
      </div>
    );
  }

  return (
    <div className="relative shrink-0 border-t border-line bg-panel/90">
      {/* Panels open upwards, over the messages, only while choosing. */}
      {panel && (
        <div className="absolute bottom-full right-2 z-20 mb-1.5 w-[min(320px,calc(100vw-16px))] rounded-lg border border-line bg-panel p-2.5 shadow-pop">
          {panel === 'food' && (
            <>
              <p className="mb-1.5 px-0.5 text-[12px] font-semibold text-ink-soft">Feed {art.name.toLowerCase()} {feedWait ? `· again in ${feedWait}s` : ''}</p>
              <div className="grid grid-cols-4 gap-1.5">
                {FOODS.map((f) => (
                  <button
                    key={f}
                    type="button"
                    disabled={!!feedWait}
                    onClick={() => send({ a: 'feed', f })}
                    className="flex flex-col items-center gap-1 rounded-md px-1 py-1.5 text-[11px] text-ink-soft hover:bg-surface disabled:opacity-40"
                    title={art.likes.includes(f) ? `${FOOD_LABEL[f]} (a favourite)` : FOOD_LABEL[f]}
                  >
                    <FoodSprite food={f} px={3} />
                    {FOOD_LABEL[f]}
                    {art.likes.includes(f) && <span className="-mt-1 text-[9px] text-danger">♥</span>}
                  </button>
                ))}
              </div>
            </>
          )}
          {panel === 'feel' && (
            <>
              <p className="mb-1.5 px-0.5 text-[12px] font-semibold text-ink-soft">Show how you feel</p>
              <div className="grid grid-cols-4 gap-1.5">
                {FEELINGS.map((f) => (
                  <button key={f} type="button" onClick={() => send({ a: 'feel', e: f })} className="flex flex-col items-center gap-0.5 rounded-md px-1 py-1.5 text-[11px] text-ink-soft hover:bg-surface" aria-label={FEELING_LABEL[f]}>
                    <span className="text-[22px] leading-none">{FEELING_EMOJI[f]}</span>
                    {FEELING_LABEL[f]}
                  </button>
                ))}
              </div>
            </>
          )}
          {panel === 'pick' && (
            <>
              <p className="mb-1.5 px-0.5 text-[12px] font-semibold text-ink-soft">Change the pet (for both of you)</p>
              <PetPicker
                current={pet.type}
                onPick={(t) => {
                  setPanel(null);
                  void e.setPet(conv, t);
                }}
              />
            </>
          )}
        </div>
      )}

      <div className="pet-dock flex h-[60px] items-stretch gap-1 sm:h-[68px]">
        {/* Stage */}
        <div ref={stage} className="pet-ground relative min-w-0 flex-1 overflow-hidden">
          <div className="absolute left-2 top-1 z-10 flex items-center gap-1.5 text-[10.5px] text-muted">
            <span className="font-semibold text-ink-soft">{art.name}</span>
            <HungerBar full={full} color={hungerColor} />
          </div>
          {food && (
            <span className="absolute bottom-[7px] transition-transform duration-200" style={{ left: `calc(${food.x * 100}% - 8px)`, transform: `scale(${1 - food.bite * 0.28})` }} aria-hidden>
              <FoodSprite food={food.kind} px={2} />
            </span>
          )}
          <div
            className="absolute bottom-[5px] ease-linear"
            style={{ left: `calc(${x * 100}% - ${x} * var(--pet-size))`, transitionProperty: 'left', transitionDuration: `${walkMs}ms` }}
          >
            {label && (
              <span className="pet-label absolute bottom-full left-1/2 mb-1 -translate-x-1/2 whitespace-nowrap rounded-full bg-ink/80 px-2 py-0.5 text-[11px] font-medium text-panel">{label}</span>
            )}
            <div ref={fx} className="pointer-events-none absolute inset-x-0 top-2" aria-hidden />
            {asleep && <span className="pet-z pointer-events-none absolute -right-2 -top-1 text-[12px] font-bold text-muted">z<span className="text-[9px]">z</span></span>}
            <button
              type="button"
              onClick={tap}
              className="block"
              style={{ transform: facing === -1 ? 'scaleX(-1)' : undefined }}
              aria-label={`${art.name}. Tap to play`}
              title={`${art.name}: tap to play`}
            >
              <span className={`block origin-bottom ${face.anim ?? ''}`}>
                <PixelPet type={pet.type} eyes={face.eyes} mouth={face.mouth} tear={face.tear} size="var(--pet-size)" />
              </span>
            </button>
          </div>
        </div>

        {/* Controls */}
        <div className="grid shrink-0 grid-cols-3 content-center gap-0.5 py-0.5 pr-1.5 sm:grid-cols-6 sm:pr-2">
          <DockButton label="Feed" active={panel === 'food'} onClick={() => setPanel((p) => (p === 'food' ? null : 'food'))}>
            <FoodSprite food={art.likes[0]} px={2} />
          </DockButton>
          <DockButton label="Feelings" active={panel === 'feel'} onClick={() => setPanel((p) => (p === 'feel' ? null : 'feel'))}>
            <PixelHeart px={2} />
          </DockButton>
          <DockButton label="Play" onClick={() => send({ a: 'play' })}>
            <span className="text-[13px] leading-none">🎾</span>
          </DockButton>
          <DockButton label="Change pet" active={panel === 'pick'} onClick={() => setPanel((p) => (p === 'pick' ? null : 'pick'))}>
            <Repeat className="size-3.5" />
          </DockButton>
          <DockButton label="Minimise (only for you)" onClick={() => (setPanel(null), setPetView(conv, 'min'))}>
            <ChevronDown className="size-3.5" />
          </DockButton>
          <DockButton label="Hide (only for you)" onClick={() => (setPanel(null), setPetView(conv, 'hidden'))}>
            <X className="size-3.5" />
          </DockButton>
        </div>
      </div>
    </div>
  );
}

function DockButton({ label, onClick, active, children }: { label: string; onClick: () => void; active?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`grid size-7 place-items-center rounded-md text-muted transition-colors hover:bg-surface hover:text-ink ${active ? 'bg-accent-soft text-accent' : ''}`}
      aria-label={label}
      title={label}
      aria-pressed={active}
    >
      {children}
    </button>
  );
}

function HungerBar({ full, color }: { full: number; color: string }) {
  return (
    <span className="flex items-center gap-1" title={`Full: ${full}%`} aria-label={`Hunger: ${full}% full`}>
      <span className="text-[11px]" aria-hidden>
        🍗
      </span>
      <span className="h-1 w-9 overflow-hidden rounded-full bg-subtle sm:h-1.5 sm:w-12">
        <span className={`block h-full rounded-full transition-[width] duration-700 ${color}`} style={{ width: `${full}%` }} />
      </span>
    </span>
  );
}

const HEART_SVG = `<svg width="14" height="12" viewBox="0 0 7 6" shape-rendering="crispEdges">${HEART.flatMap((r, y) =>
  [...r].map((ch, x) => (ch === 'x' ? `<rect x="${x}" y="${y}" width="1" height="1" fill="#e8364f"/>` : '')),
).join('')}</svg>`;
