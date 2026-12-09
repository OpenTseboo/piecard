// Ringtones, "do not disturb" and notification levels. Pure: used by the client (IncomingCall, Notifier) and the
// settings page. Stored per user in user.sounds (jsonb), synced to every device via the 'sounds' realtime event.

export const BUILTIN = ['nordlicht', 'glas', 'puls', 'welle', 'retro', 'klassik'] as const;
export type Level = 'all' | 'mentions' | 'off';
export type Rule = { tone?: string; messages?: Level; ringThrough?: boolean }; // unset: falls back
export type Sounds = {
  tone: string; // builtin name or own ringtone id
  volume: number; // ringing, 0–100 (separate from the call volume)
  messageSound: 'tropfen' | 'klick' | 'none';
  dndUntil: string | null; // manual "do not disturb"; far future = until switched off
  offlineUntil: string | null; // "appear offline": no presence, read receipts or typing for others; same format
  schedule: { on: boolean; from: string; to: string; weekend: boolean }; // "HH:MM", local time of the device
  repeatThrough: boolean; // the same person twice within 3 min rings through
  rules: Record<string, Rule & { kind: 'person' | 'room' }>; // key: user id or conversation id
  phoneTone: string; // ringtone for phone calls (a contact's own tone wins)
  phoneDnd: boolean; // do-not-disturb also silences phone calls
  phoneWaiting: boolean; // ring during another call (call waiting)
  phoneAllDevices: boolean; // ring on all devices, not just this one
  phoneUnknownSilent: boolean; // callers not in the contacts do not ring
};

export const DEFAULTS: Sounds = {
  tone: 'nordlicht', volume: 80, messageSound: 'tropfen', dndUntil: null, offlineUntil: null,
  schedule: { on: false, from: '19:00', to: '08:00', weekend: true }, repeatThrough: true, rules: {},
  phoneTone: 'klassik', phoneDnd: true, phoneWaiting: true, phoneAllDevices: true, phoneUnknownSilent: false,
};
export const FOREVER = '9999-12-31T00:00:00.000Z';
export const REPEAT_MS = 3 * 60_000;

export const withDefaults = (s: Partial<Sounds> | null | undefined): Sounds =>
  ({ ...DEFAULTS, ...s, schedule: { ...DEFAULTS.schedule, ...s?.schedule }, rules: s?.rules ?? {} });

// Person before room before default.
export function pickTone(s: Sounds, from: string, conversationId: string): { tone: string; source: 'person' | 'room' | 'default' } {
  if (s.rules[from]?.tone) return { tone: s.rules[from].tone!, source: 'person' };
  if (s.rules[conversationId]?.tone) return { tone: s.rules[conversationId].tone!, source: 'room' };
  return { tone: s.tone, source: 'default' };
}

export const appearOffline = (s: Sounds, now: Date) => !!s.offlineUntil && new Date(s.offlineUntil) > now;

const minutes = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

export function inDnd(s: Sounds, now: Date): boolean {
  if (s.dndUntil && new Date(s.dndUntil) > now) return true;
  if (!s.schedule.on) return false;
  const day = now.getDay();
  if (s.schedule.weekend && (day === 0 || day === 6)) return true;
  const t = now.getHours() * 60 + now.getMinutes(), a = minutes(s.schedule.from), b = minutes(s.schedule.to);
  return a <= b ? t >= a && t < b : t >= a || t < b; // 19:00–08:00 wraps midnight
}

// lastRing: when this person last rang me (before this ring), if known.
export function shouldRing(s: Sounds, from: string, conversationId: string, now: Date, lastRing?: number): boolean {
  if (!inDnd(s, now)) return true;
  if (s.rules[from]?.ringThrough || s.rules[conversationId]?.ringThrough) return true;
  return s.repeatThrough && lastRing != null && now.getTime() - lastRing < REPEAT_MS;
}

// Phone call: contact tone before phone default; contact == null means an unknown caller.
export function phoneRing(s: Sounds, contact: { tone: string | null; ringThrough: boolean } | null, now: Date, opts: { lastRing?: number; inCall: boolean }): { ring: boolean; tone: string } {
  const tone = contact?.tone || s.phoneTone;
  if (!contact && s.phoneUnknownSilent) return { ring: false, tone };
  if (opts.inCall && !s.phoneWaiting) return { ring: false, tone };
  if (s.phoneDnd && inDnd(s, now) && !contact?.ringThrough && !(s.repeatThrough && opts.lastRing != null && now.getTime() - opts.lastRing < REPEAT_MS)) return { ring: false, tone };
  return { ring: true, tone };
}

// Conversation rule, then a rule for the author, then the default: DMs all, everything else only mentions.
export function messageLevel(s: Sounds, conversationId: string, authorId: string, dm: boolean): Level {
  return s.rules[conversationId]?.messages ?? s.rules[authorId]?.messages ?? (dm ? 'all' : 'mentions');
}

// "@raum" / "@room" mention everyone in the conversation (both work in either language).
export const ROOM = ['raum', 'room'];

// ponytail: a mention is "@" plus my full or first name in the text, or @raum; no mention tokens in the stored text.
export function mentions(text: string, myName: string): boolean {
  const lower = text.toLocaleLowerCase();
  return /@(raum|room)(?![\p{L}\p{N}])/u.test(lower) || [myName, myName.split(' ')[0]].some((n) => lower.includes(`@${n.toLocaleLowerCase()}`));
}

// Where a tone is assigned (for "used in 1 room – reset there to default?").
export const usesOf = (s: Sounds, tone: string) => ({
  default: s.tone === tone,
  phone: s.phoneTone === tone,
  rules: Object.entries(s.rules).filter(([, r]) => r.tone === tone).map(([k, r]) => ({ id: k, kind: r.kind })),
});

// Removes a tone everywhere: default falls back to Nordlicht, rules lose their tone.
export function dropTone(s: Sounds, tone: string): Sounds {
  const rules = Object.fromEntries(Object.entries(s.rules).map(([k, r]) => [k, r.tone === tone ? { ...r, tone: undefined } : r]));
  return { ...s, tone: s.tone === tone ? DEFAULTS.tone : s.tone, phoneTone: s.phoneTone === tone ? DEFAULTS.phoneTone : s.phoneTone, rules };
}

// Settings from the client are untrusted: keep only known fields with valid values.
const LEVELS = ['all', 'mentions', 'off'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const ID = /^[0-9a-f-]{36}$/i;
const iso = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
export function clean(x: unknown, tones: string[]): Sounds {
  const s = (x && typeof x === 'object' ? x : {}) as Record<string, any>;
  const tone = (v: unknown) => (typeof v === 'string' && ((BUILTIN as readonly string[]).includes(v) || tones.includes(v)) ? v : undefined);
  const sch = s.schedule ?? {};
  const rules: Sounds['rules'] = {};
  for (const [k, r] of Object.entries((s.rules ?? {}) as Record<string, any>).slice(0, 200)) {
    if (!ID.test(k) || !r || (r.kind !== 'person' && r.kind !== 'room')) continue;
    rules[k] = { kind: r.kind, tone: tone(r.tone), messages: LEVELS.includes(r.messages) ? r.messages : undefined, ringThrough: r.ringThrough === true || undefined };
  }
  return {
    tone: tone(s.tone) ?? DEFAULTS.tone,
    volume: Number.isFinite(s.volume) ? Math.round(Math.max(0, Math.min(100, s.volume))) : DEFAULTS.volume,
    messageSound: ['tropfen', 'klick', 'none'].includes(s.messageSound) ? s.messageSound : DEFAULTS.messageSound,
    dndUntil: iso(s.dndUntil),
    offlineUntil: iso(s.offlineUntil),
    schedule: { on: sch.on === true, from: HHMM.test(sch.from) ? sch.from : DEFAULTS.schedule.from, to: HHMM.test(sch.to) ? sch.to : DEFAULTS.schedule.to, weekend: sch.weekend !== false },
    repeatThrough: s.repeatThrough !== false,
    rules,
    phoneTone: tone(s.phoneTone) ?? DEFAULTS.phoneTone,
    phoneDnd: s.phoneDnd !== false,
    phoneWaiting: s.phoneWaiting !== false,
    phoneAllDevices: s.phoneAllDevices !== false,
    phoneUnknownSilent: s.phoneUnknownSilent === true,
  };
}
