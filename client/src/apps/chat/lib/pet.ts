/**
 * Shared pixel pet: one per direct chat, shared by both people.
 *
 * Shared state travels as signed chat events (like messages, so it syncs
 * when the other person comes back online):
 *  - `pet`     { type }         which pet lives in this chat (latest wins; never expires)
 *  - `pet-act` { a: 'feed', f } / { a: 'feel', e } / { a: 'play' }   (expire with messages)
 * Hiding or minimising the pet is only for this device (localStorage).
 */

export const PET_TYPES = ['cat', 'dog', 'rabbit', 'panda', 'fox', 'penguin', 'dino', 'hamster', 'bird'] as const;
export type PetType = (typeof PET_TYPES)[number];

export const FOODS = ['milk', 'fish', 'meat', 'carrot', 'apple', 'seeds', 'cookie'] as const;
export type Food = (typeof FOODS)[number];

export const FEELINGS = ['love', 'happy', 'sad', 'angry', 'affection', 'sleepy', 'surprised', 'hug'] as const;
export type Feeling = (typeof FEELINGS)[number];

export const FEELING_EMOJI: Record<Feeling, string> = {
  love: '❤️',
  happy: '😊',
  sad: '😢',
  angry: '😡',
  affection: '🥰',
  sleepy: '😴',
  surprised: '😲',
  hug: '🤗',
};
export const FEELING_LABEL: Record<Feeling, string> = {
  love: 'Love',
  happy: 'Happy',
  sad: 'Sad',
  angry: 'Angry',
  affection: 'Affection',
  sleepy: 'Sleepy',
  surprised: 'Surprised',
  hug: 'Hug',
};
export const FOOD_LABEL: Record<Food, string> = { milk: 'Milk', fish: 'Fish', meat: 'Meat', carrot: 'Carrot', apple: 'Apple', seeds: 'Seeds', cookie: 'Cookies' };

export type PetAct = { a: 'feed'; f: Food } | { a: 'feel'; e: Feeling } | { a: 'play' };
export interface PetActEvent {
  id: string;
  author: string;
  ts: number;
  act: PetAct;
}

/** Each person can feed once a minute, and send a feeling or play every few seconds. */
export const FEED_COOLDOWN_MS = 60_000;
export const FEEL_COOLDOWN_MS = 4_000;
export const PLAY_COOLDOWN_MS = 3_000;

// ---------------------------------------------------------------- fullness

const START = 60;
const DECAY_PER_HOUR = 100 / 10; // empty after about 10 hours without food
const PER_MEAL = 30;

/** 0 (starving) to 100 (full), from the feeding history both people share. */
export function fullness(feeds: number[], adoptedAt: number, now = Date.now()): number {
  let level = START;
  let at = adoptedAt;
  for (const ts of [...feeds].filter((t) => t >= adoptedAt).sort((a, b) => a - b)) {
    level = Math.max(0, level - ((ts - at) / 3_600_000) * DECAY_PER_HOUR);
    level = Math.min(100, level + PER_MEAL);
    at = ts;
  }
  return Math.round(Math.max(0, level - ((now - at) / 3_600_000) * DECAY_PER_HOUR));
}

// ---------------------------------------------------------------- sprites
//
// 16 × 16 pixel art. Each pet is written as its left half (8 columns) and
// mirrored; the face (eyes and mouth) is drawn on top for each expression.
// Palette keys: o outline, a main, b light, c accent, k black, w white.

export interface PetArt {
  name: string;
  half: string[];
  pal: Record<string, string>;
  /** Left eye position (the right one is mirrored). */
  eye: [number, number];
  /** Row of the mouth. */
  mouthY: number;
  eyeColor?: string;
  /** Favourite foods: eaten with extra hearts. */
  likes: Food[];
}

const OUT = '#3b2a22';

export const PETS: Record<PetType, PetArt> = {
  cat: {
    name: 'Cat',
    half: ['........', '.oo.....', '.oco....', '.occo...', '.oaaoooo', '.oaaaaaa', 'oaaaaaaa', 'oaaaaaaa', 'oaabbbbc', '.oaabbbb', '..oooooo', '..oaaaaa', '.oaabbbb', '.oaabbbb', '.oaabbbb', '..oooooo'],
    pal: { o: OUT, a: '#f4a340', b: '#ffe3b8', c: '#f29bb0' },
    eye: [4, 6],
    mouthY: 9,
    likes: ['fish', 'milk'],
  },
  dog: {
    name: 'Dog',
    half: ['........', '........', '..oooooo', '.occoaaa', 'occcoaaa', 'occcoaaa', 'occcaaaa', '.occaaaa', '..oabbbk', '..oabbbb', '...ooooo', '..oaaaaa', '.oaabbbb', '.oaabbbb', '.oaabbbb', '..oooooo'],
    pal: { o: OUT, a: '#c98a4b', b: '#f3d6a8', c: '#7a4a26', k: '#222' },
    eye: [4, 6],
    mouthY: 9,
    likes: ['meat', 'cookie'],
  },
  rabbit: {
    name: 'Rabbit',
    half: ['..ooo...', '..obo...', '..obo...', '..obo...', '..obooo.', '.oaaaaaa', 'oaaaaaaa', 'oaaaaaaa', 'oabaaaac', '.oaaaaaa', '..oooooo', '..oaaaaa', '.oaaaaaa', '.oaaaaaa', '.oaaaaaa', '..oooooo'],
    pal: { o: '#6b6b7b', a: '#f7f7f7', b: '#ffc4d4', c: '#f28aa8' },
    eye: [4, 6],
    mouthY: 9,
    likes: ['carrot', 'apple'],
  },
  panda: {
    name: 'Panda',
    half: ['........', '........', '.cc.....', 'cccooooo', 'ccoaaaaa', '.oaaaaaa', 'oacccaaa', 'oacccaaa', 'oaaaaaac', '.oaaaaaa', '..oooooo', '..occccc', '.occaaaa', '.oaaaaaa', '.occaaaa', '..oooooo'],
    pal: { o: '#222', a: '#fafafa', c: '#262626' },
    eye: [3, 6],
    mouthY: 9,
    eyeColor: '#fafafa',
    likes: ['apple', 'cookie'],
  },
  fox: {
    name: 'Fox',
    half: ['........', '.o......', '.coo....', '.caao...', '.oaaaooo', 'oaaaaaaa', 'oaaaaaaa', 'obbaaaaa', '.obbbbbk', '..obbbbb', '...ooooo', '..oaaaaa', '.oaabbbb', '.oaabbbb', '.oaabbbb', '..oooooo'],
    pal: { o: OUT, a: '#ee7b30', b: '#fff6ee', c: '#3a2a20', k: '#222' },
    eye: [4, 6],
    mouthY: 9,
    likes: ['meat', 'apple'],
  },
  penguin: {
    name: 'Penguin',
    half: ['........', '........', '...ooooo', '..oaaaaa', '.oaaaaaa', '.oabbbbb', '.oabbbbb', 'oaabbbbb', 'oaabbbbc', 'oaabbbbb', 'oaabbbbb', 'oaabbbbb', '.oaabbbb', '.oaabbbb', '..oooooo', '...cc...'],
    pal: { o: '#151824', a: '#2b2f45', b: '#fbfbfb', c: '#f59e2b' },
    eye: [5, 6],
    mouthY: 9,
    likes: ['fish'],
  },
  dino: {
    name: 'Dinosaur',
    half: ['........', '...c....', '..oooooo', '.oaaaaaa', 'caaaaaaa', 'oaaaaaaa', 'oaaaaaaa', 'oaaaaaaa', 'oaaaaaaa', 'obbbbbbb', '.ooooooo', '..oaaaaa', '.oaabbbb', 'coaabbbb', '.oaabbbb', '..oo..oo'],
    pal: { o: '#1f4d24', a: '#5fbf5a', b: '#c8eca8', c: '#2f8a3a' },
    eye: [4, 6],
    mouthY: 9,
    likes: ['meat', 'carrot'],
  },
  hamster: {
    name: 'Hamster',
    half: ['........', '........', '........', '.oo.....', 'ocoooooo', 'oaaaaaaa', 'oaaaaaaa', 'oaaaaaaa', 'oacbbbbb', 'oabbbbbc', 'oabbbbbb', '.oabbbbb', '.oabbbbb', '.oaabbbb', '..oooooo', '..cc....'],
    pal: { o: OUT, a: '#e8b06a', b: '#fffaf0', c: '#f5a3b5' },
    eye: [4, 6],
    mouthY: 10,
    likes: ['seeds', 'carrot'],
  },
  bird: {
    name: 'Bird',
    half: ['........', '........', '....oooo', '...oaaaa', '..oaaaaa', '.oaaaaaa', '.oaaaaaa', '.oaaaaac', 'oaaaaabb', 'oaaabbbb', 'oaaabbbb', '.oaabbbb', '.oaabbbb', '..oabbbb', '...ooooo', '...c..c.'],
    pal: { o: '#1d3f5e', a: '#4fa3e0', b: '#fff3b0', c: '#f2a33a' },
    eye: [5, 6],
    mouthY: 8,
    likes: ['seeds', 'apple'],
  },
};

export type Eyes = 'open' | 'closed' | 'happy' | 'sad' | 'angry' | 'surprised' | 'love';
export type Mouth = 'none' | 'smile' | 'frown' | 'open' | 'flat';

/** Pixels of the pet with a face: [x, y, colour][] on a 16 × 16 grid. */
export function petPixels(type: PetType, eyes: Eyes, mouth: Mouth, tear = false): [number, number, string][] {
  const art = PETS[type];
  const out = new Map<string, [number, number, string]>();
  const put = (x: number, y: number, c: string) => x >= 0 && x < 16 && y >= 0 && y < 16 && out.set(`${x},${y}`, [x, y, c]);
  art.half.forEach((row, y) => {
    const full = row + [...row].reverse().join('');
    [...full].forEach((ch, x) => {
      const c = art.pal[ch];
      if (c) put(x, y, c);
    });
  });
  const ink = '#1b1b1f';
  const eyeC = art.eyeColor ?? ink;
  const [ex, ey] = art.eye;
  for (const side of [0, 1] as const) {
    const x = side ? 15 - ex : ex;
    const out1 = side ? 1 : -1; // towards the outside of the face
    switch (eyes) {
      case 'open':
        put(x, ey, eyeC);
        put(x, ey + 1, eyeC);
        break;
      case 'closed':
        put(x, ey + 1, eyeC);
        put(x + out1, ey + 1, eyeC);
        break;
      case 'happy':
        put(x - 1, ey + 1, eyeC);
        put(x, ey, eyeC);
        put(x + 1, ey + 1, eyeC);
        break;
      case 'sad':
        put(x, ey + 1, eyeC);
        put(x - out1, ey, eyeC);
        break;
      case 'angry':
        put(x, ey, eyeC);
        put(x, ey + 1, eyeC);
        put(x + out1, ey - 2, ink);
        put(x, ey - 1, ink);
        break;
      case 'surprised':
        put(x, ey, eyeC);
        put(x, ey + 1, eyeC);
        put(x + out1, ey, eyeC);
        put(x + out1, ey + 1, eyeC);
        break;
      case 'love':
        put(x - 1, ey, '#e8364f');
        put(x + 1, ey, '#e8364f');
        put(x - 1, ey + 1, '#e8364f');
        put(x, ey + 1, '#e8364f');
        put(x + 1, ey + 1, '#e8364f');
        put(x, ey + 2, '#e8364f');
        break;
    }
    if (tear) {
      put(x, ey + 2, '#4fb3ff');
      put(x, ey + 3, '#4fb3ff');
    }
  }
  const my = art.mouthY;
  switch (mouth) {
    case 'smile':
      put(6, my, ink);
      put(7, my + 1, ink);
      put(8, my + 1, ink);
      put(9, my, ink);
      break;
    case 'frown':
      put(6, my + 1, ink);
      put(7, my, ink);
      put(8, my, ink);
      put(9, my + 1, ink);
      break;
    case 'open':
      put(7, my, ink);
      put(8, my, ink);
      put(7, my + 1, '#c2344d');
      put(8, my + 1, '#c2344d');
      break;
    case 'flat':
      put(7, my, ink);
      put(8, my, ink);
      break;
  }
  return [...out.values()];
}

// Food sprites (8 × 8).
export const FOOD_ART: Record<Food, { rows: string[]; pal: Record<string, string> }> = {
  milk: { rows: ['..bbbb..', '..obbo..', '.owwwwo.', '.owwwwo.', '.obbbbo.', '.owwwwo.', '.owwwwo.', '..oooo..'], pal: { o: '#8a94a6', w: '#ffffff', b: '#4f8ef7' } },
  fish: { rows: ['........', '..aaaa.a', '.aaaaaaa', 'akaaaaaa', '.aaaaaaa', '..aaaa.a', '........', '........'], pal: { a: '#6fa8c9', k: '#1b1b1f' } },
  meat: { rows: ['....aaa.', '...aaaaa', '...aaaaa', '....aaa.', '...w....', '..w.....', '.ww.....', 'ww......'], pal: { a: '#b5523b', w: '#f5efe6' } },
  carrot: { rows: ['.....gg.', '....g.g.', '....aa..', '...aaa..', '..aaa...', '..aa....', '.aa.....', '.a......'], pal: { a: '#f28c28', g: '#3fa34d' } },
  apple: { rows: ['....s...', '...sgg..', '.rr.rr..', 'rrrrrrr.', 'rrrrrrr.', 'rrrrrrr.', '.rrrrr..', '..r.r...'], pal: { r: '#e23b3b', g: '#3fa34d', s: '#6b4423' } },
  seeds: { rows: ['........', '..y.....', '....y.y.', '.y......', '...y..y.', '.y..y...', '......y.', '........'], pal: { y: '#c9a227' } },
  cookie: { rows: ['..aaaa..', '.aakaaa.', 'aaaaaka.', 'akaaaaaa', 'aaaakaaa', '.aaaaaa.', '..aaaa..', '........'], pal: { a: '#d9a35f', k: '#5a3a1e' } },
};

export const HEART = ['.xx.xx.', 'xxxxxxx', 'xxxxxxx', '.xxxxx.', '..xxx..', '...x...'];

// -------------------------------------------------------------- local view

type View = 'shown' | 'min' | 'hidden';
const VIEW_KEY = 'humble.pet.view';

/** This device only: shown, minimised or hidden, per chat. */
export function petView(conv: string): View {
  try {
    return (JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') as Record<string, View>)[conv] ?? 'shown';
  } catch {
    return 'shown';
  }
}
export function setPetView(conv: string, v: View) {
  try {
    const all = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') as Record<string, View>;
    if (v === 'shown') delete all[conv];
    else all[conv] = v;
    localStorage.setItem(VIEW_KEY, JSON.stringify(all));
  } catch {
    /* storage unavailable */
  }
  window.dispatchEvent(new CustomEvent('humble:pet-view', { detail: conv }));
}
