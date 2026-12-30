/// <reference lib="webworker" />
/**
 * Speech to text on the person's own device (docs/COMM-HUB.md "Voice typing"): TinyASR (Apache 2.0,
 * https://github.com/dkaraush/tinyasr) as WebAssembly, in this worker so the page stays quick. The sound comes in from
 * the page as numbers, the text goes back, and nothing else leaves: the only requests are for the model files.
 */
import { toHinglish } from "./hinglish";
import { VOICE_LANGUAGES, type VoiceLanguage } from "./languages";
import { VOICE_SAMPLE_RATE, type FromVoiceWorker, type ToVoiceWorker } from "./protocol";
import manifest from "./voice-files.json";

type FileKey = Exclude<keyof typeof manifest.files, "license">;

/** TinyASR's C API (include/tinyasr.h) as its web build exports it. Pointers are numbers. */
type Exports = {
  memory: WebAssembly.Memory;
  tinyasr_alloc(n: number): number;
  tinyasr_dealloc(p: number, n: number): void;
  tinyasr_load(asr: number, asrLen: number, vad: number, vadLen: number, err: number, errLen: number): number;
  tinyasr_free(m: number): void;
  tinyasr_file_new(m: number, lang: number, beam: number, err: number, errLen: number): number;
  tinyasr_file_push(f: number, pcm: number, n: number): void;
  tinyasr_file_finish(f: number): void;
  tinyasr_file_next(f: number): number;
  tinyasr_file_position(f: number): number;
  tinyasr_file_free(f: number): void;
};
type Word = { text: string; join?: boolean };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const say = (m: FromVoiceWorker) => scope.postMessage(m);

// ── The files: downloaded once, checked, then kept in this browser ────────────────────────────────────────────────

// The service worker (public/sw.js) leaves caches called "asr-voice…" alone when it updates.
const CACHE = `asr-voice-${manifest.commit.slice(0, 12)}`;

async function openCache(): Promise<Cache | null> {
  try {
    const cache = await caches.open(CACHE);
    for (const k of await caches.keys()) if (k.startsWith("asr-voice-") && k !== CACHE) await caches.delete(k);
    return cache;
  } catch {
    return null; // Private windows may have none: the browser's own cache still helps.
  }
}

async function sha256(data: Uint8Array<ArrayBuffer>): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function download(url: string, bytes: number, hash: string, onBytes: (n: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  const res = await fetch(url, { credentials: "omit" });
  if (!res.ok || !res.body) throw new Error(`${url}: ${res.status}`);
  const out = new Uint8Array(bytes);
  const reader = res.body.getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > bytes) throw new Error(`${url}: too long`);
    out.set(value, at);
    at += value.length;
    onBytes(at);
  }
  if (at !== bytes || (await sha256(out)) !== hash) throw new Error(`${url}: not the file we expect`);
  return out;
}

/** The files asked for, from this browser's cache or the network. Progress is told only when something is downloaded. */
async function getFiles(base: string, keys: FileKey[]): Promise<Uint8Array<ArrayBuffer>[]> {
  const cache = await openCache();
  const urls = keys.map((k) => `${base}/${manifest.files[k].file}`);
  const found = await Promise.all(urls.map((u) => cache?.match(u).catch(() => undefined)));
  const got = keys.map(() => 0);
  const total = keys.reduce((n, k, i) => n + (found[i] ? 0 : manifest.files[k].bytes), 0);
  let told = -1;
  const progress = () => {
    const part = got.reduce((a, b) => a + b, 0) / total;
    if (part - told < 0.01 && part < 1) return;
    told = part;
    say({ type: "download", part });
  };
  if (total) progress();
  return Promise.all(
    keys.map(async (k, i) => {
      const hit = found[i];
      if (hit) return new Uint8Array(await hit.arrayBuffer());
      const f = manifest.files[k];
      const once = () => download(urls[i]!, f.bytes, f.sha256, (n) => ((got[i] = n), progress()));
      // A phone changing networks breaks a download: once more before giving up.
      const data = await once().catch(once);
      // A full disk only means downloading again next time.
      await cache?.put(urls[i]!, new Response(data, { headers: { "content-type": f.type, "content-length": String(f.bytes) } })).catch(() => undefined);
      return data;
    }),
  );
}

async function gunzip(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}

// ── The recogniser ────────────────────────────────────────────────────────────────────────────────────────────────

let x: Exports | null = null;
let loaded: { pack: string; model: number } | null = null;

const memory = () => new Uint8Array(x!.memory.buffer);

function put(data: Uint8Array): number {
  const p = x!.tinyasr_alloc(data.length);
  memory().set(data, p);
  return p;
}

function read(p: number): string {
  const m = memory();
  let end = p;
  while (m[end]) end++;
  return new TextDecoder().decode(m.slice(p, end));
}

/** Runs a call that says what went wrong in a buffer, and gives nothing back when it did. */
function orThrow(call: (err: number, len: number) => number): number {
  const err = x!.tinyasr_alloc(512);
  memory()[err] = 0;
  const p = call(err, 512);
  const why = read(err);
  x!.tinyasr_dealloc(err, 512);
  if (!p) throw new Error(why || "TinyASR didn't start");
  return p;
}

/** Whether this browser runs relaxed SIMD (the faster build): i8x16.relaxed_swizzle in the smallest module. */
const RELAXED = [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1, 13, 0, 65, 0, 253, 15, 65, 0, 253, 15, 253, 128, 2, 11];

async function ready(base: string, language: VoiceLanguage): Promise<number> {
  const { pack } = VOICE_LANGUAGES[language];
  if (loaded?.pack === pack) return loaded.model;
  const [wasm, vadGz, packGz] = await getFiles(base, [WebAssembly.validate(new Uint8Array(RELAXED)) ? "wasmRelaxed" : "wasm", "vad", pack]);
  const [vad, asr] = await Promise.all([gunzip(vadGz!), gunzip(packGz!)]);
  if (!x) x = (await WebAssembly.instantiate(wasm!, { env: { now: () => performance.now() / 1000 } })).instance.exports as unknown as Exports;
  // One model at a time: each takes about 120 MB of memory.
  if (loaded) x.tinyasr_free(loaded.model);
  loaded = null;
  const [a, v] = [put(asr), put(vad)];
  try {
    loaded = { pack, model: orThrow((err, len) => x!.tinyasr_load(a, asr.length, v, vad.length, err, len)) };
  } finally {
    x.tinyasr_dealloc(a, asr.length);
    x.tinyasr_dealloc(v, vad.length);
  }
  return loaded.model;
}

function recognise(model: number, code: string, beam: number, sound: Float32Array, onPart: (part: number) => void): string {
  const name = new TextEncoder().encode(`${code}\0`);
  const lang = put(name);
  const file = orThrow((err, len) => x!.tinyasr_file_new(model, lang, beam, err, len));
  x!.tinyasr_dealloc(lang, name.length);
  const seconds = sound.length / VOICE_SAMPLE_RATE;
  let text = "";
  const drain = () => {
    for (let p; (p = x!.tinyasr_file_next(file)); ) {
      for (const w of JSON.parse(read(p)) as Word[]) text += (text && !w.join ? " " : "") + w.text;
      onPart(x!.tinyasr_file_position(file) / seconds);
    }
  };
  try {
    const step = 5 * VOICE_SAMPLE_RATE;
    for (let at = 0; at < sound.length; at += step) {
      const piece = sound.subarray(at, at + step);
      const p = x!.tinyasr_alloc(piece.length * 4);
      new Float32Array(x!.memory.buffer, p, piece.length).set(piece);
      x!.tinyasr_file_push(file, p, piece.length);
      x!.tinyasr_dealloc(p, piece.length * 4);
      drain();
    }
    x!.tinyasr_file_finish(file);
    drain();
  } finally {
    x!.tinyasr_file_free(file);
  }
  return text.trim();
}

function transcribe(model: number, language: VoiceLanguage, sound: Float32Array, onPart: (part: number) => void): string {
  const { code } = VOICE_LANGUAGES[language];
  // Greedy (1), not the library's default beam of 4: on short takes the beam sometimes answers with nothing at all
  // (docs/COMM-HUB.md "Voice typing"), and greedy is faster. The beam gets a go when greedy heard nothing.
  const text = recognise(model, code, 1, sound, onPart) || recognise(model, code, 4, sound, onPart);
  // "..." at the end is the model's sign for "cut off": in a chat message it's just the end.
  const tidy = text.replace(/\s*(?:\.{3}|…)$/, ".").trim();
  return language === "hinglish" ? toHinglish(tidy) : tidy;
}

// One thing at a time: "prepare" (sent as recording starts) and the take after it share one download.
let queue: Promise<unknown> = Promise.resolve();
scope.onmessage = (ev: MessageEvent<ToVoiceWorker>) => {
  const m = ev.data;
  const take = m.type === "transcribe" ? m.take : null;
  queue = queue.then(async () => {
    let model: number;
    try {
      model = await ready(m.base, m.language);
      say({ type: "ready" });
    } catch (e) {
      console.warn("Voice typing: the model didn't load", e);
      return say({ type: "failed", take, reason: "download" });
    }
    if (m.type !== "transcribe") return;
    try {
      say({ type: "text", take: m.take, text: transcribe(model, m.language, m.sound, (part) => say({ type: "written", take: m.take, part })) });
    } catch (e) {
      console.warn("Voice typing: the recording wasn't transcribed", e);
      say({ type: "failed", take, reason: "transcribe" });
    }
  });
};
