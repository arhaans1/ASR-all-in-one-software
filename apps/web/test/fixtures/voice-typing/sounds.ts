import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

// Sounds for voice typing's tests (docs/COMM-HUB.md "Voice typing"), one channel at 16 kHz, also used by
// apps/e2e/tests/351-voice-typing.spec.ts. silero_vad.onnx.gz is the file the app downloads (voice-files.json; MIT).
const here = (name: string) => new URL(name, import.meta.url);

export const sileroGz = () => readFileSync(here("./silero_vad.onnx.gz"));
export const sileroFile = () => new Uint8Array(gunzipSync(sileroGz()));

/** "Mera payment pending hai, can you check?" in a computer's voice. */
export function speech(): Float32Array {
  const wav = readFileSync(here("./speech.wav"));
  const from = wav.indexOf("data") + 8;
  return Float32Array.from({ length: (wav.length - from) >> 1 }, (_, i) => wav.readInt16LE(from + i * 2) / 32768);
}

/** The same numbers every time (mulberry32). */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function atLevel(x: Float32Array, level: number) {
  const now = Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length);
  return x.map((v) => (v * level) / now);
}

export const silence = (seconds: number) => new Float32Array(seconds * 16_000);

/** A quiet room: noise that's stronger the lower it is. */
export function roomTone(seconds: number, level = 0.003, seed = 1) {
  const r = random(seed);
  const [low, mid] = [{ v: 0 }, { v: 0 }];
  return atLevel(
    Float32Array.from({ length: seconds * 16_000 }, () => {
      const w = r() * 2 - 1;
      low.v += 0.02 * (w - low.v);
      mid.v += 0.1 * (w - mid.v);
      return low.v * 4 + mid.v * 2 + w * 0.2;
    }),
    level,
  );
}

/** Knocks on a desk, far away. Seeds that fool TinyASR's own detector into "Aur yeh ek bahut ba" are in the test. */
export function thumps(seconds: number, level: number, seed: number) {
  const r = random(seed);
  const n = seconds * 16_000;
  let y = 0;
  const x = Float32Array.from({ length: n }, () => (y += 0.05 * (r() * 2 - 1 - y)) * 0.05);
  for (let k = 0; k < seconds * 1.5; k++) {
    const at = Math.floor(r() * (n - 4000));
    const hz = 70 + r() * 120;
    for (let i = 0; i < 4000; i++) x[at + i]! += Math.exp(-i / 700) * Math.sin((i / 16_000) * 2 * Math.PI * hz);
  }
  return atLevel(x, level);
}
