import { VOICE_SAMPLE_RATE } from "./protocol";
import { SILERO_CHUNK } from "./silero";

/**
 * Whether anyone spoke, and where (docs/COMM-HUB.md "Voice typing"). TinyASR writes something about any sound it's given:
 * a rumble its own detector took for speech for 0.03 s became "Aur yeh ek bahut ba". So a take is only written down when
 * there's enough speech in it, only its speech is written down, and little speech can't make a long sentence.
 */
const SECONDS = SILERO_CHUNK / VOICE_SAMPLE_RATE; // per answer of the detector: 0.032

/** Silero's own thresholds: speech starts above ON and goes on until at or below OFF. */
const ON = 0.5;
const OFF = 0.35;
/** Noise now and then passes ON, but hardly ever this; every spoken word does. */
const SURE = 0.9;

/** A word on its own ("ji", "ok") takes about this long. */
const MIN_VOICED = 0.28;
const MIN_SURE = 0.18;
/** The least part of the speech that's beyond doubt: a cough has a third, a word half or more. */
const SURE_PART = 0.4;
/**
 * How loud the speech is (root mean square, 1 is the loudest): below the first it's silence, whatever it sounds like. A
 * word or two must be louder. Not more: people with a quiet microphone talk whole sentences at 0.0005.
 */
const MIN_LEVEL = 0.0003;
const MIN_LEVEL_LITTLE = 0.002;
/** Seconds of speech below which more is asked of it, and its text is checked for made-up words. */
const LITTLE = 1;

const PAUSE = 0.1; // quiet for this long ends a stretch
const NEAR = 0.4; // a blip this close to speech is part of it
const AROUND = 0.6; // kept before and after a stretch: a word's soft edges, and the pauses the model ends sentences by

export type Heard = {
  /** Seconds of speech, and of speech beyond doubt. */
  voiced: number;
  sure: number;
  level: number;
  /** Where the speech is, as [from, to) in samples, in order and apart. */
  parts: [number, number][];
};

/** What the detector's odds (one for each 32 ms of `sound`) say was spoken. */
export function heardIn(odds: ArrayLike<number>, sound: Float32Array): Heard {
  const chunks = (s: number) => Math.ceil(s / SECONDS);
  const stretches: { from: number; to: number; sure: number }[] = [];
  let now: { from: number; to: number; sure: number } | null = null;
  for (let i = 0; i < odds.length; i++) {
    const p = odds[i]!;
    if (!now && p > ON) now = { from: i, to: i, sure: 0 };
    if (!now) continue;
    if (p > OFF) now.to = i + 1;
    if (p > SURE) now.sure++;
    if (i + 1 - now.to >= chunks(PAUSE) || i === odds.length - 1) {
      stretches.push(now);
      now = null;
    }
  }
  // A blip isn't speech, unless it's right next to some.
  const near = chunks(NEAR);
  const around = chunks(AROUND);
  const spoken = stretches.filter((s) => s.sure * SECONDS >= MIN_SURE / 2);
  const kept = stretches.filter((s) => spoken.some((o) => s.from - o.to <= near && o.from - s.to <= near));
  let [voiced, sure, power] = [0, 0, 0];
  const parts: [number, number][] = [];
  for (const s of kept) {
    voiced += s.to - s.from;
    sure += s.sure;
    for (let i = s.from * SILERO_CHUNK; i < s.to * SILERO_CHUNK; i++) power += sound[i]! ** 2;
    const [from, to] = [Math.max(0, s.from - around) * SILERO_CHUNK, Math.min(sound.length, (s.to + around) * SILERO_CHUNK)];
    const last = parts.at(-1);
    if (last && from <= last[1]) last[1] = to;
    else parts.push([from, to]);
  }
  return { voiced: voiced * SECONDS, sure: sure * SECONDS, level: voiced ? Math.sqrt(power / (voiced * SILERO_CHUNK)) : 0, parts };
}

/** Whether there's anything to write down. */
const anyoneSpoke = (h: Heard) => h.voiced >= MIN_VOICED && h.sure >= Math.max(MIN_SURE, h.voiced * SURE_PART) && h.level >= (h.voiced < LITTLE ? MIN_LEVEL_LITTLE : MIN_LEVEL);

/** Only the speech, end to end. */
function speechOf(sound: Float32Array, parts: [number, number][]): Float32Array {
  const out = new Float32Array(parts.reduce((n, [from, to]) => n + to - from, 0));
  let at = 0;
  for (const [from, to] of parts) {
    out.set(sound.subarray(from, to), at);
    at += to - from;
  }
  return out;
}

/** What the Hindi pack writes when it's unsure ("and this is a very …"), usually cut off in its last word. */
const STOCK = /^(?:और|अब) यह एक बहुत(?:\s+\p{L}\p{M}*|\s+ही)?$/u;

/** Whether the model's words (before ours are made of them) can't have been said in the little speech there was. */
function madeUp(text: string, { voiced }: Heard): boolean {
  if (voiced >= LITTLE) return false;
  const bare = text.replace(/[^\p{L}\p{M}\p{N}\s]/gu, "").trim();
  const words = bare.toLowerCase().split(/\s+/);
  // More words than anyone says in that time: 3 in half a second.
  if (words.length > 1 + 4 * voiced) return true;
  if (STOCK.test(bare)) return true;
  // The last word broken off after one letter, or one word over and over.
  if (words.length >= 3 && /^[\u0904-\u0939][\p{M}]*$/u.test(words.at(-1)!)) return true;
  return words.length >= 3 && new Set(words).size === 1;
}

/**
 * What was said in `sound`, or "" when nobody spoke. `decode` is the recogniser, with how many readings it weighs. Greedy
 * (1), not TinyASR's default of 4: on short takes that sometimes answers with nothing at all, and greedy is faster. It gets
 * a go when greedy heard nothing, and after it the whole take.
 */
export function writtenDown(odds: ArrayLike<number>, sound: Float32Array, decode: (sound: Float32Array, beam: number) => string): string {
  const heard = heardIn(odds, sound);
  if (!anyoneSpoke(heard)) return "";
  const speech = speechOf(sound, heard.parts);
  const text = decode(speech, 1) || decode(speech, 4) || decode(sound, 1);
  return madeUp(text, heard) ? "" : text;
}
