import { chromium } from "playwright-core";
import { makeSink, startRecorder, type Recorder } from "./audio";
import { leaveCall, lookAt, sayInChat, stepIn, turnOnCaptions } from "./meet-page";
import type { Call } from "./meeting";

/** `__name`: tsx names functions with it, and the ones sent into the page expect to find it there. */
const PAGE_START = `
globalThis.__name ??= (f) => f;
(() => {
  const hide = () => document.documentElement?.append(Object.assign(document.createElement("style"), { textContent: "video { visibility: hidden !important }" }));
  document.documentElement ? hide() : addEventListener("DOMContentLoaded", hide);
})();`;

/** Opens a meeting in its own browser with its own sound. Nothing is given a camera or a microphone. */
export async function openCall(o: {
  url: string;
  name: string;
  file: string;
  sink: string;
  format: "webm" | "mp3";
  kbps: number;
  notice: string | null;
  googleState: string | null;
  chromium?: string;
  save: Call["save"];
}): Promise<Call & { close: () => Promise<void> }> {
  const sink = await makeSink(o.sink);
  let recorder: Recorder | null = null;
  try {
    const browser = await chromium.launch({
      headless: false,
      executablePath: o.chromium,
      env: { ...process.env, PULSE_SINK: sink.name } as Record<string, string>,
      // Playwright mutes pages by itself only when headless; this one has to be heard.
      ignoreDefaultArgs: ["--mute-audio"],
      args: [
        "--lang=en-US",
        "--autoplay-policy=no-user-gesture-required",
        "--window-size=800,600",
        // Several browsers share one screen: the covered ones keep going.
        "--disable-backgrounding-occluded-windows",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
      ],
    });
    // A small window asks Meet for small pictures, which are never shown: only the sound is kept.
    const context = await browser.newContext({ locale: "en-US", viewport: { width: 800, height: 600 }, permissions: [], ...(o.googleState ? { storageState: o.googleState } : {}) });
    await context.addInitScript({ content: PAGE_START });
    const page = await context.newPage();
    const url = new URL(o.url);
    url.searchParams.set("hl", "en");
    await page.goto(url.toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });
    return {
      look: () => lookAt(page),
      stepIn: () => stepIn(page, o.name),
      captions: () => turnOnCaptions(page),
      notice: async () => void (o.notice && (await sayInChat(page, o.notice))),
      startRecording: async () => void (recorder = startRecorder(sink.name, o.file, o.format, o.kbps)),
      recorderEnded: () => recorder?.ended() ?? false,
      save: o.save,
      close: async () => {
        await recorder?.stop();
        await leaveCall(page).catch(() => undefined);
        await browser.close().catch(() => undefined);
        await sink.remove();
      },
    };
  } catch (error) {
    await sink.remove();
    throw error;
  }
}
