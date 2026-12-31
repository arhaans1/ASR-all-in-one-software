import type { Browser } from "playwright-core";
import { makeSink, startRecorder, type Recorder } from "./audio";
import { launchBrowser, type GoogleAccount } from "./google";
import { leaveCall, lookAt, sayInChat, seePage, stepIn, turnOnCaptions } from "./meet-page";
import type { Call, Seen } from "./meeting";
import { OpenError } from "./worker";

/** `__name`: tsx names functions with it, and the ones sent into the page expect to find it there. */
const PAGE_START = `
globalThis.__name ??= (f) => f;
(() => {
  const hide = () => document.documentElement?.append(Object.assign(document.createElement("style"), { textContent: "video { visibility: hidden !important }" }));
  document.documentElement ? hide() : addEventListener("DOMContentLoaded", hide);
})();`;
/** After pressing Ask to join, how long the page gets before it's pressed again. */
const ASK_EVERY_MS = 8_000;

/** Opens a meeting in its own browser with its own sound. Nothing is given a camera or a microphone. */
export async function openCall(o: {
  url: string;
  name: string;
  file: string;
  sink: string;
  format: "webm" | "mp3";
  kbps: number;
  notice: string | null;
  google: GoogleAccount;
  chromium?: string;
  save: Call["save"];
}): Promise<Call & { close: () => Promise<void> }> {
  const sink = await makeSink(o.sink);
  let recorder: Recorder | null = null;
  let browser: Browser | null = null;
  try {
    browser = await launchBrowser({
      path: o.chromium,
      env: { PULSE_SINK: sink.name },
      log: (m) => console.log(`[bot] ${m}`),
      args: [
        "--autoplay-policy=no-user-gesture-required",
        // Small, so that Meet sends small pictures, which are never shown: only the sound is kept.
        "--window-size=1024,720",
        // Several browsers share one screen: the covered ones keep going.
        "--disable-backgrounding-occluded-windows",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
      ],
    });
    const state = await o.google.state();
    // No made-up size or name: the page sees the window and the browser as they are.
    const context = await browser.newContext({ locale: "en-US", viewport: null, permissions: [], ...(state ? { storageState: state.path } : {}) });
    await context.addInitScript({ content: PAGE_START });
    const page = await context.newPage();
    const url = new URL(o.url);
    url.searchParams.set("hl", "en");
    let guest = !state;
    const see = async (): Promise<Seen> => {
      const s = await seePage(page);
      return { ...s, text: `${!state ? "Joined as a guest" : guest ? "Its Google sign-in had ended" : "Signed in to Google"}\n${s.text}` };
    };
    try {
      await page.goto(url.toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });
    } catch (error) {
      throw new OpenError(`the meeting's page didn't open (${error instanceof Error ? error.message.split("\n")[0] : "error"})`, await see());
    }
    let asked = 0;
    return {
      look: async () => {
        const view = await lookAt(page);
        if (view.guest && !guest) {
          guest = true;
          o.google.ended();
        }
        return view;
      },
      stepIn: async () => {
        if (Date.now() - asked < ASK_EVERY_MS) return;
        if (await stepIn(page, o.name)) asked = Date.now();
      },
      own: () => ({ names: guest ? [] : o.google.names(), signedIn: !guest }),
      signInEnded: () => !!state && guest,
      see,
      captions: () => turnOnCaptions(page),
      notice: async () => void (o.notice && (await sayInChat(page, o.notice))),
      startRecording: async () => void (recorder = startRecorder(sink.name, o.file, o.format, o.kbps)),
      recorderEnded: () => recorder?.ended() ?? false,
      save: o.save,
      close: async () => {
        await recorder?.stop();
        await leaveCall(page).catch(() => undefined);
        if (state && !guest) await o.google.keep(context, state.from).catch(() => undefined);
        await browser?.close().catch(() => undefined);
        await sink.remove();
      },
    };
  } catch (error) {
    await browser?.close().catch(() => undefined);
    await sink.remove();
    throw error;
  }
}
