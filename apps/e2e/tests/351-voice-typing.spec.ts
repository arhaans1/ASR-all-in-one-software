import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";
import manifest from "../../web/src/lib/voice-typing/voice-files.json" with { type: "json" };
import { roomTone, silence, sileroGz, speech, thumps } from "../../web/test/fixtures/voice-typing/sounds";
import { buildEnv } from "../servers/env";
import { db, newWorkspace, signInAdded, unique, uniquePhone } from "./helpers";
import { chattyRecogniser } from "./voice-model";

// Voice typing in chats (docs/COMM-HUB.md "Voice typing"): the microphone in Team Chat, the Client Hub, a thread and a
// client's direct messages writes what's said into the box, to edit and send. Chromium's fake microphone; the worker
// with the speech model is a stand-in that speaks its protocol (lib/voice-typing/protocol.ts), except in the last test,
// where the real worker decides whether anyone spoke. Screenshots go to
// test-results/voice-typing/.
const SHOTS = join(process.cwd(), "test-results", "voice-typing");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`) });

test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
  },
  permissions: ["microphone"],
});

type Voice = { made: number; asked: { type: string; language: string; samples: number }[]; hold: boolean; offline: boolean; text: string; release?: () => void };
declare global {
  interface Window {
    __voice: Voice;
  }
}

/** The stand-in: downloads "at once" (or holds at 42% while `hold`), then answers each take with `text`. */
async function fakeTranscriber(page: Page) {
  await page.addInitScript(() => {
    const voice: Voice = (window.__voice = { made: 0, asked: [], hold: false, offline: false, text: "Kal ka meeting 5 baje hai, please sab log join karna." });
    const Real = window.Worker;
    class Stand extends EventTarget {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror = null;
      gone = false;
      held: Promise<void> = Promise.resolve();
      say(data: unknown) {
        if (!this.gone) this.onmessage?.(new MessageEvent("message", { data }));
      }
      postMessage(m: { type: string; language: string; take?: number; sound?: Float32Array }) {
        voice.asked.push({ type: m.type, language: m.language, samples: m.sound?.length ?? 0 });
        if (voice.offline) {
          setTimeout(() => this.say({ type: "failed", take: m.take ?? null, reason: "download" }), 0);
        } else if (m.type === "prepare") {
          this.held = voice.hold ? new Promise((resolve) => (voice.release = resolve)) : Promise.resolve();
          setTimeout(() => this.say({ type: "download", part: 0.42 }), 0);
          void this.held.then(() => setTimeout(() => this.say({ type: "ready" }), 0));
        } else void this.held.then(() => setTimeout(() => this.say({ type: "text", take: m.take, text: voice.text }), 150));
      }
      terminate() {
        this.gone = true;
      }
    }
    window.Worker = new Proxy(Real, {
      construct(target, args: ConstructorParameters<typeof Worker>) {
        if (args[1]?.name !== "voice-typing") return new target(...args);
        voice.made++;
        return new Stand();
      },
    });
  });
}

const mic = (box: Page | ReturnType<Page["locator"]>) => box.getByRole("button", { name: "Voice typing", exact: true });
const stop = (box: Page | ReturnType<Page["locator"]>) => box.getByRole("button", { name: "Stop and write it down" });
const SAID = "Kal ka meeting 5 baje hai, please sab log join karna.";

test("voice typing: records, writes at the cursor, and sends as a normal message, on both sides of the chat", async ({ page, browser }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fakeTranscriber(page);
  const { agencyId, subAccountId } = await newWorkspace(page, "Speako");
  const uploads: string[] = [];
  page.on("request", (r) => r.method() === "PUT" && uploads.push(r.url()));

  // ── The Client Hub, agency side ──
  await page.goto(`/agency/${agencyId}/chat`);
  await page.getByRole("region", { name: "Client accounts" }).getByRole("link", { name: /Speako Clinic/ }).click();
  const composer = page.locator("[data-chat-composer]").first();
  const general = page.getByRole("textbox", { name: "Message #General" });
  await expect(general).toBeVisible();
  // Nothing is loaded before the first tap.
  expect(await page.evaluate(() => window.__voice.made)).toBe(0);

  // In the middle of what's typed; the composer keeps its size in every state.
  await general.fill("Hi team, thanks!");
  await general.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(8, 8));
  const before = await composer.boundingBox();
  await page.evaluate(() => (window.__voice.hold = true));
  await mic(composer).click();
  const timer = composer.getByRole("timer");
  await expect(timer).toHaveText("0:01");
  await expect(composer.getByText("Listening…")).toBeVisible();
  await expect(composer.getByRole("progressbar", { name: "Setting up voice typing" })).toHaveAttribute("aria-valuenow", "42");
  await expect(composer.getByRole("button", { name: "Send" })).toBeDisabled();
  for (const name of ["Emoji", "Bold"]) await expect(composer.getByRole("button", { name, exact: true })).toBeDisabled();
  expect(await composer.boundingBox()).toEqual(before);
  await shot(page, "recording");
  await stop(composer).click();
  await expect(composer.getByText("Setting up… 42%")).toBeVisible();
  expect(await composer.boundingBox()).toEqual(before);
  await shot(page, "setting-up");
  await page.evaluate(() => ((window.__voice.hold = false), window.__voice.release?.()));
  await expect(general).toHaveValue(`Hi team, ${SAID} thanks!`);
  await expect(general).toBeFocused();
  expect(await general.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(9 + SAID.length);

  // The words are ordinary text: edited, then sent.
  await page.keyboard.type(" Theek hai?");
  await general.press("Enter");
  const sent = page.getByTestId("comm-messages").locator("article", { hasText: `Hi team, ${SAID} Theek hai? thanks!` });
  await expect(sent).toBeVisible();
  await expect(sent.locator("audio")).toHaveCount(0);

  // The recording reached the worker as sound at 16 kHz, in Hinglish, and went nowhere else.
  const asked = await page.evaluate(() => window.__voice.asked);
  expect(asked.map((a) => [a.type, a.language])).toEqual([["prepare", "hinglish"], ["transcribe", "hinglish"]]);
  expect(asked[1]!.samples).toBeGreaterThan(8_000);
  expect(asked[1]!.samples).toBeLessThan(16_000 * 20);
  expect(uploads).toEqual([]);

  // Cancel, by its button and by Escape: nothing is written, and nothing is transcribed.
  for (const way of ["button", "Escape"]) {
    await mic(composer).click();
    await expect(timer).toBeVisible();
    if (way === "button") await composer.getByRole("button", { name: "Cancel voice typing" }).click();
    else await page.keyboard.press("Escape");
    await expect(timer).toHaveCount(0);
  }
  await expect(general).toHaveValue("");
  expect((await page.evaluate(() => window.__voice.asked)).filter((a) => a.type === "transcribe")).toHaveLength(1);

  // The language is remembered on this device.
  await composer.getByRole("button", { name: "Voice typing language: Hinglish" }).click();
  await expect(page.getByRole("menuitem")).toHaveCount(3);
  await page.waitForTimeout(300); // the menu fades in
  await shot(page, "languages");
  await page.getByRole("menuitem", { name: /^Hindi/ }).click();
  await page.reload();
  await expect(composer.getByRole("button", { name: "Voice typing language: Hindi" })).toBeVisible();

  // A thread's box, in dark mode.
  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
    window.__voice.text = "ठीक है।";
  });
  await sent.hover();
  await sent.getByRole("button", { name: "Reply in thread" }).click();
  const thread = page.getByRole("complementary", { name: "Thread" });
  await mic(thread).click();
  await expect(thread.getByRole("timer")).toHaveText("0:01");
  await shot(page, "thread-dark");
  await stop(thread).click();
  await expect(thread.getByRole("textbox", { name: "Reply…" })).toHaveValue("ठीक है।");

  // ── The client's side: Team Chat on a phone ──
  const email = `${unique("cleo")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Add user" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Email").fill(email);
  await add.getByLabel("Phone number").fill(uniquePhone());
  await add.getByRole("button", { name: "Add to team" }).click();
  await expect(add).toBeHidden();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, permissions: ["microphone"] });
  const cleo = await ctx.newPage();
  await fakeTranscriber(cleo);
  await signInAdded(cleo, "Cleo Client", email);
  await cleo.waitForURL(new RegExp(`/s/${subAccountId}`));
  await cleo.goto(`/s/${subAccountId}/team-chat`);
  const box = cleo.locator("[data-chat-composer]").first();
  if (!(await box.isVisible())) await cleo.getByRole("link", { name: /General/ }).first().click();
  await expect(box).toBeVisible();
  await shot(cleo, "phone-idle");
  const size = await box.boundingBox();
  await mic(box).tap();
  await expect(box.getByRole("timer")).toHaveText("0:01");
  expect(await box.boundingBox()).toEqual(size);
  expect(await cleo.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(cleo, "phone-recording");
  // Everything fits with room between, on a small phone too: the bar, Stop and Send in one row, emoji and formatting under it.
  for (const width of [390, 320]) {
    await cleo.setViewportSize({ width, height: 844 });
    const at = async (l: ReturnType<Page["locator"]>) => (await l.boundingBox())!;
    const row = [await at(box.getByRole("button", { name: "Attach files" })), await at(box.locator("[data-voice-typing]")), await at(stop(box)), await at(box.getByRole("button", { name: "Send" }))];
    const under = await Promise.all(["Emoji", "Bold", "Italic", "Underline", "Strikethrough"].map((name) => at(box.getByRole("button", { name, exact: true }))));
    for (const [line, gap] of [[row, 8], [under, 0]] as const) {
      expect(line[0]!.x).toBeGreaterThanOrEqual(0);
      expect(line.at(-1)!.x + line.at(-1)!.width).toBeLessThanOrEqual(width);
      line.slice(1).forEach((b, i) => expect(b.x - line[i]!.x - line[i]!.width, `${width}px, ${i}`).toBeGreaterThanOrEqual(gap - 0.5));
    }
    expect(row[2]!.x - row[1]!.x - row[1]!.width).toBeGreaterThanOrEqual(14);
    expect(Math.min(...under.map((b) => b.y))).toBeGreaterThanOrEqual(Math.max(...row.map((b) => b.y + b.height)) - 0.5);
    await shot(cleo, `phone-recording-${width}`);
  }
  await cleo.setViewportSize({ width: 390, height: 844 });
  await stop(box).tap();
  const words = box.getByRole("textbox");
  await expect(words).toHaveValue(SAID);
  await expect(words).not.toBeFocused(); // no keyboard over the text to read
  await box.getByRole("button", { name: "Send" }).tap();
  await expect(cleo.getByTestId("comm-messages").locator("article", { hasText: SAID }).first()).toBeVisible();

  // ── A direct message with the client, from the agency ──
  const [user] = await db<{ id: string }[]>`select id from auth.users where email = ${email}`;
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}&dm=${user!.id}`);
  await expect(page.getByText("Only the two of you see this")).toBeVisible();
  await mic(composer).click();
  await expect(timer).toHaveText("0:01");
  await general.press("Enter"); // ends the take; it doesn't send
  await expect(general).toHaveValue(SAID);
  await general.press("Enter");
  await expect(page.getByTestId("comm-messages").locator("article", { hasText: SAID })).toBeVisible();
  await ctx.close();
});

test("voice typing: a refused microphone, nothing said, a failed download and an old browser are explained", async ({ page }) => {
  test.setTimeout(120_000);
  await fakeTranscriber(page);
  const { agencyId } = await newWorkspace(page, "Mutely");
  await page.goto(`/agency/${agencyId}/chat`);
  await page.getByRole("region", { name: "Client accounts" }).getByRole("link", { name: /Mutely Clinic/ }).click();
  const composer = page.locator("[data-chat-composer]").first();
  await expect(mic(composer)).toBeEnabled();

  await page.evaluate(() => {
    const md = navigator.mediaDevices;
    const real = md.getUserMedia.bind(md);
    md.getUserMedia = async () => {
      md.getUserMedia = real;
      throw new DOMException("Permission denied", "NotAllowedError");
    };
  });
  await mic(composer).click();
  await expect(composer.getByRole("alert")).toContainText("Microphone access is blocked");
  // Refused: the model wasn't fetched for nothing.
  expect(await page.evaluate(() => window.__voice.made)).toBe(0);

  await page.evaluate(() => (window.__voice.text = ""));
  await mic(composer).click();
  await expect(composer.getByRole("timer")).toHaveText("0:01");
  await expect(composer.getByRole("alert")).toHaveCount(0);
  await stop(composer).click();
  await expect(composer.getByRole("alert")).toContainText("Didn't catch any words");

  await page.evaluate(() => (window.__voice.offline = true));
  await mic(composer).click();
  await expect(composer.getByRole("timer")).toHaveText("0:01");
  await stop(composer).click();
  await expect(composer.getByRole("alert")).toContainText("couldn't be downloaded");

  // An older browser without what the model needs: the microphone is dimmed, and says why.
  await page.addInitScript(() => Object.defineProperty(window, "DecompressionStream", { value: undefined }));
  await page.reload();
  await expect(mic(composer)).toHaveAttribute("aria-disabled", "true");
  await expect(mic(composer)).toHaveAttribute("title", /needs a newer browser/);
  await mic(composer).click({ force: true });
  await expect(composer.getByRole("alert")).toContainText("needs a newer browser");
});

/** Puts the files the worker needs in its cache, as if downloaded: the real speech detector, and a recogniser that always answers. */
async function chattyModel(page: Page, words: string[]) {
  const files = Object.entries(manifest.files).map(([key, f]) => {
    const data = key.startsWith("wasm") ? chattyRecogniser(words) : key === "vad" ? sileroGz() : gzipSync("a speech model");
    return { url: `${buildEnv.NEXT_PUBLIC_R2_PUBLIC_URL}/${manifest.folder}/${f.file}`, base64: Buffer.from(data).toString("base64") };
  });
  await page.evaluate(
    async ({ files, name }) => {
      const cache = await caches.open(name);
      for (const f of files) await cache.put(f.url, new Response(Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))));
    },
    { files, name: `asr-voice-${manifest.commit.slice(0, 12)}` },
  );
}

/** From now on the page's microphone hears `sound`, once, then silence. */
async function hear(page: Page, sound: Float32Array) {
  const base64 = Buffer.from(sound.buffer, sound.byteOffset, sound.byteLength).toString("base64");
  await page.evaluate((base64) => {
    navigator.mediaDevices.getUserMedia = async () => {
      const samples = new Float32Array(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer);
      const audio = new AudioContext();
      await audio.resume();
      const buffer = audio.createBuffer(1, samples.length, 16_000);
      buffer.copyToChannel(samples, 0);
      const source = audio.createBufferSource();
      source.buffer = buffer;
      const out = audio.createMediaStreamDestination();
      source.connect(out);
      source.start();
      return out.stream;
    };
  }, base64);
}

test("voice typing: silence and low noise write nothing in any language, though the recogniser makes words up; speech is written", async ({ page }) => {
  test.setTimeout(180_000);
  const { agencyId } = await newWorkspace(page, "Hushly");
  await page.goto(`/agency/${agencyId}/chat`);
  await page.getByRole("region", { name: "Client accounts" }).getByRole("link", { name: /Hushly Clinic/ }).click();
  const composer = page.locator("[data-chat-composer]").first();
  const box = page.getByRole("textbox", { name: "Message #General" });
  await expect(mic(composer)).toBeEnabled();
  await chattyModel(page, ["और", "यह", "एक", "बहुत", "ब"]);

  for (const [language, writes] of [["Hinglish", "Aur yeh ek bahut ba"], ["Hindi", "और यह एक बहुत ब"], ["English", "और यह एक बहुत ब"]] as const) {
    await composer.getByRole("button", { name: /^Voice typing language/ }).click();
    await page.getByRole("menuitem", { name: new RegExp(`^${language}`) }).click();
    await box.fill("Hi");
    for (const [name, sound] of [["silence", silence(3)], ["room tone", roomTone(3)], ["a far knock", thumps(3, 0.003, 22)], ["speech", speech()]] as const) {
      await test.step(`${language}: ${name}`, async () => {
        await hear(page, sound);
        await mic(composer).click();
        await expect(composer.getByRole("timer")).toHaveText("0:03");
        await stop(composer).click();
        await expect(composer.locator("[data-voice-typing]")).toHaveCount(0);
        if (name === "speech") {
          await expect(box).toHaveValue(new RegExp(`^Hi ${writes}`));
          await expect(composer.getByRole("alert")).toHaveCount(0);
        } else {
          await expect(composer.getByRole("alert")).toContainText("Didn't catch any words");
          await expect(box).toHaveValue("Hi");
        }
      });
    }
  }
});
