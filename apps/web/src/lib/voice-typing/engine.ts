import { normalizeR2Base } from "@asr/core/r2-public";
import type { VoiceLanguage } from "./languages";
import type { FromVoiceWorker, ToVoiceWorker } from "./protocol";
import { voiceFilesBase } from "./support";

/**
 * The page's side of the voice typing worker: one per page, made on the first tap of the microphone (nothing is
 * downloaded before that) and closed after a few quiet minutes, because the model takes about 120 MB of memory. Opening
 * it again reads the model from this browser's cache.
 */
const QUIET_MS = 3 * 60_000;

export class VoiceTypingError extends Error {
  constructor(readonly reason: "download" | "transcribe") {
    super(reason);
  }
}

type Listener = { onDownload?: (part: number | null) => void; onWritten?: (part: number) => void };
type Job = Listener & { resolve: (text: string) => void; reject: (e: Error) => void };

let worker: Worker | null = null;
let quiet: ReturnType<typeof setTimeout> | null = null;
let takes = 0;
/** What the last "prepare" wants to hear. */
let preparing: Listener | null = null;
let downloading = false;
const jobs = new Map<number, Job>();

function close(error?: Error) {
  worker?.terminate();
  worker = null;
  preparing = null;
  downloading = false;
  if (quiet) clearTimeout(quiet);
  quiet = null;
  for (const [take, job] of jobs) {
    jobs.delete(take);
    if (error) job.reject(error);
  }
}

function rest() {
  if (quiet) clearTimeout(quiet);
  quiet = setTimeout(() => (jobs.size ? rest() : close()), QUIET_MS);
}

const everyone = () => [...(preparing ? [preparing] : []), ...jobs.values()];

function open(): Worker {
  rest();
  if (worker) return worker;
  worker = new Worker(new URL("./voice-worker.ts", import.meta.url), { type: "module", name: "voice-typing" });
  worker.onmessage = (ev: MessageEvent<FromVoiceWorker>) => {
    const m = ev.data;
    rest();
    if (m.type === "download" || m.type === "ready") {
      downloading = m.type === "download";
      return everyone().forEach((l) => l.onDownload?.(m.type === "download" ? m.part : null));
    }
    // A download that broke while the person was still speaking is tried again once they stop.
    if (m.take === null) return;
    const job = jobs.get(m.take);
    if (!job) return;
    if (m.type === "written") return job.onWritten?.(m.part);
    jobs.delete(m.take);
    if (m.type === "text") job.resolve(m.text);
    else job.reject(new VoiceTypingError(m.reason));
  };
  // The worker itself didn't load, or ran out of memory.
  worker.onerror = (e) => {
    e.preventDefault?.();
    close(new VoiceTypingError("transcribe"));
  };
  return worker;
}

const base = () => voiceFilesBase(normalizeR2Base(process.env.NEXT_PUBLIC_R2_PUBLIC_URL), window.location.origin);
const send = (m: ToVoiceWorker, transfer: Transferable[] = []) => open().postMessage(m, transfer);

/** Gets the language's model ready while the person speaks. */
export function prepareVoiceTyping(language: VoiceLanguage, listener: Listener) {
  send({ type: "prepare", language, base: base() });
  preparing = listener;
}

/** The words in a recording. It never leaves the device. `cancel` stops the work at once; the promise then never settles. */
export function transcribeOnDevice(sound: Float32Array<ArrayBuffer>, language: VoiceLanguage, listener: Listener): { text: Promise<string>; cancel: () => void } {
  const take = ++takes;
  const text = new Promise<string>((resolve, reject) => jobs.set(take, { ...listener, resolve, reject }));
  send({ type: "transcribe", take, language, base: base(), sound }, [sound.buffer]);
  return {
    text,
    cancel() {
      if (!jobs.delete(take)) return;
      // Recognising can only be stopped with its worker. A download goes on, so the next tap doesn't start it over.
      if (!downloading) close();
    },
  };
}
