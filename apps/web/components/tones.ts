// Client-only playback of ringtones and message sounds.
// ponytail: the five built-in tones are synthesized (WebAudio) instead of shipped audio files; the mobile apps will
// need real files (iOS Library/Sounds), render them from these patterns then.
import { inDesktop } from '@/lib/desktop';
import { BUILTIN } from '@/lib/sounds';

type Note = [freq: number, at: number, dur: number];
type Pattern = { wave: OscillatorType; notes: Note[]; every: number; gain: number };
const P: Record<(typeof BUILTIN)[number], Pattern> = {
  nordlicht: { wave: 'sine', gain: 0.2, every: 3, notes: [[523, 0, 0.5], [659, 0.18, 0.5], [784, 0.36, 0.5], [1047, 0.54, 0.9]] },
  glas: { wave: 'triangle', gain: 0.2, every: 2.5, notes: [[1568, 0, 0.6], [2093, 0.15, 0.8], [1568, 0.9, 0.6], [2093, 1.05, 0.8]] },
  puls: { wave: 'square', gain: 0.06, every: 2, notes: [[440, 0, 0.12], [440, 0.2, 0.12], [440, 0.4, 0.12]] },
  welle: { wave: 'sine', gain: 0.18, every: 4, notes: [[392, 0, 1.6], [523, 1.2, 2]] },
  retro: { wave: 'square', gain: 0.05, every: 3, notes: Array.from({ length: 10 }, (_, i): Note => [i % 2 ? 1200 : 1000, i * 0.08, 0.08]) },
  klassik: { wave: 'sine', gain: 0.18, every: 5, notes: Array.from({ length: 10 }, (_, i): Note => [i % 2 ? 450 : 425, i * 0.1, 0.1]) }, // two-tone phone ring: 1 s on, 4 s off
};
export const isBuiltin = (tone: string): tone is keyof typeof P => tone in P;

let ctx: AudioContext | null = null;
const audio = () => (ctx ??= new AudioContext());

// Browsers block sound until the user has clicked or typed on the page once. The desktop app turns that off (apps/desktop).
// ponytail: macOS WKWebView keeps its default; if the app stays silent there before a click, set it in apps/desktop too.
export const audioReady = () => typeof navigator === 'undefined' || inDesktop() || (navigator.userActivation?.hasBeenActive ?? true);
if (typeof window !== 'undefined') {
  const unlock = () => { audio().resume(); window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);
}

function synth(p: Pattern, volume: number) {
  const c = audio(), t0 = c.currentTime + 0.02;
  for (const [f, at, dur] of p.notes) {
    const o = c.createOscillator(), g = c.createGain();
    o.type = p.wave;
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t0 + at);
    g.gain.exponentialRampToValueAtTime(p.gain * volume, t0 + at + Math.min(0.02, dur / 4));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur);
    o.connect(g).connect(c.destination);
    o.start(t0 + at);
    o.stop(t0 + at + dur + 0.05);
  }
}

// Only one tone at a time: starting a preview stops the previous one.
let current: (() => void) | null = null;
export function playTone(tone: string, volume: number, loop = true): () => void {
  current?.();
  const v = Math.max(0, Math.min(100, volume)) / 100;
  let stop: () => void;
  if (isBuiltin(tone)) {
    audio().resume();
    const p = P[tone];
    synth(p, v);
    const t = loop ? setInterval(() => synth(p, v), p.every * 1000) : undefined;
    stop = () => clearInterval(t);
  } else {
    const a = new Audio(`/api/ringtones/${tone}`);
    a.volume = v;
    a.loop = loop;
    a.ontimeupdate = () => { if (a.currentTime > 30) { if (loop) a.currentTime = 0; else a.pause(); } }; // max 30 s
    a.play().catch(() => {});
    stop = () => { a.pause(); a.src = ''; };
  }
  const me = () => { stop(); if (current === me) current = null; };
  current = me;
  return me;
}

export function playMessageSound(kind: 'tropfen' | 'klick' | 'none') {
  if (kind === 'none' || !audioReady()) return;
  const c = audio();
  c.resume(); // WebKit (desktop app on Linux/macOS) suspends the context while the window is in the background
  const t = c.currentTime + 0.01, o = c.createOscillator(), g = c.createGain();
  if (kind === 'tropfen') { o.frequency.setValueAtTime(1400, t); o.frequency.exponentialRampToValueAtTime(500, t + 0.15); }
  else { o.type = 'square'; o.frequency.value = 2200; }
  const dur = kind === 'tropfen' ? 0.18 : 0.03;
  g.gain.setValueAtTime(0.15, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}
