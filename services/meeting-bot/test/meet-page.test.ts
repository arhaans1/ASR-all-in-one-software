import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leaveCall, lookAt, sayInChat, seePage, stepIn, turnOnCaptions } from "../src/meet-page";
import { FAKE_MEET } from "./fake-meet";

/** What the bot sees and presses, on a page made like Google Meet's. Needs a Chromium; left out where there is none. */

const start = () => chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined }).catch(() => null);
const browser: Browser | null = await start();

describe.skipIf(!browser)("the Meet page", () => {
  let page: Page;
  beforeAll(async () => void (page = await browser!.newPage()));
  beforeEach(async () => {
    await page.route("https://meet.google.com/**", (r) => r.fulfill({ contentType: "text/html", body: FAKE_MEET }));
    await page.addInitScript("globalThis.__name ??= (f) => f");
    await page.goto("https://meet.google.com/abc-defg-hij");
  });
  afterAll(() => browser?.close());
  const say = (js: string) => page.evaluate(js);

  it("types its name, asks to join, waits and gets in", async () => {
    expect(await lookAt(page)).toMatchObject({ phase: "prejoin", guest: true });
    expect(await stepIn(page, "ASR Notetaker")).toBe(false); // The name first, then the button.
    expect(await stepIn(page, "ASR Notetaker")).toBe(true);
    expect(await say("asked")).toBe("ASR Notetaker");
    expect((await lookAt(page)).phase).toBe("waiting");
    await say("admit()");
    expect(await lookAt(page)).toMatchObject({ phase: "in_call", people: ["ASR Notetaker", "Asha Rao"], captionsOn: false, captions: [] });
  });

  it("reads captions with their speakers, microphone marks, chat and leaving", async () => {
    await stepIn(page, "Bot");
    await stepIn(page, "Bot");
    await say("admit()");
    await turnOnCaptions(page);
    await say(`caption("Asha Rao", "Hello there")`);
    const first = await lookAt(page);
    expect(first).toMatchObject({ captionsOn: true, captions: [{ name: "Asha Rao", text: "11:Hello there" }], speaking: [] });
    await say(`caption("Asha Rao", "Hello there everyone"); caption("Ravi", "Hi"); mark("Asha Rao")`);
    const next = await lookAt(page);
    expect(next.captions.map((c) => [c.name, c.text])).toEqual([["Asha Rao", "20:Hello there everyone"], ["Ravi", "2:Hi"]]);
    expect(next.captions[0]!.key).toBe(first.captions[0]!.key);
    expect(next.speaking).toEqual(["Asha Rao"]);
    await sayInChat(page, "Recording");
    expect(await say("chat")).toEqual(["Recording"]);
    await leaveCall(page);
    expect((await lookAt(page)).phase).toBe("ended");
  });

  // As in a real meeting on 31 December 2026, where "visual_effects", "keep_outline" and "keep_off" were taken for people.
  const icon = (word: string, attrs = 'class="google-material-icons notranslate" aria-hidden="true"') => `<button aria-label="x"><i ${attrs}>${word}</i></button>`;
  const HOST = "Arhaan Srivastv (ASR Media Pro)";
  const tile = (id: string, inside: string) => `<div data-participant-id="${id}">${inside}<div jsname="QgSmzd" class="quiet"></div></div>`;
  const inCall = (tiles: string) => say(`document.body.innerHTML = ${JSON.stringify(`${tiles}<button aria-label="Leave call"></button>`)}`);
  const speak = (id: string) => say(`document.querySelector('[data-participant-id="${id}"] [jsname]').className = "talk"`);

  it("takes names, not the words Meet's icons are made of", async () => {
    const self = 'data-self-name="ASR Team Operations"';
    await inCall(
      tile("me", `${icon("visual_effects")}<div class="notranslate" ${self}>ASR Team Operations</div>`) +
        tile("host", `${icon("keep_outline")}<span class="google-symbols notranslate">mic</span><div class="notranslate" ${self}>${HOST}</div>`) +
        tile("screen", `${icon("keep_off")}<span class="notranslate">${HOST} (Presenting)</span>`),
    );
    expect(await lookAt(page)).toMatchObject({ people: ["ASR Team Operations", HOST, `${HOST} (Presenting)`], own: ["ASR Team Operations"], nameless: 0, speaking: [] });
    await speak("screen");
    expect((await lookAt(page)).speaking).toEqual([`${HOST} (Presenting)`]);
  });

  it("knows an icon by its font or its word, and finds a name in the tile's labels", async () => {
    await inCall(
      tile("a", `<span class="notranslate" style="font-family: 'Google Symbols'">keep</span><span class="notranslate">Asha Rao</span>`) +
        tile("b", `<span class="notranslate">keep_off</span><button aria-label="Unpin Ravi's presentation from your main screen"></button>`) +
        tile("c", `<div class="notranslate">${icon("more_vert")}<span aria-hidden="true">close</span></div>`),
    );
    expect(await lookAt(page)).toMatchObject({ people: ["Asha Rao", "Ravi's presentation"], nameless: 1 });
  });

  it("reads captions without the icons beside the name", async () => {
    await inCall(`${tile("a", "")}<div role="region" aria-label="Captions"><div><img alt=""><i class="google-material-icons notranslate">mic</i><span>Asha Rao</span><div>Hello</div></div></div>`);
    expect((await lookAt(page)).captions).toMatchObject([{ name: "Asha Rao", text: "5:Hello" }]);
  });

  it("joins signed in without typing a name", async () => {
    await say('signIn("ASR Team")');
    expect(await lookAt(page)).toMatchObject({ phase: "prejoin", guest: false });
    expect(await stepIn(page, "ASR Notetaker")).toBe(true);
    expect(await say("asked")).toBe("ASR Team");
  });

  it("shows what the page said, with a picture and without the address's extras", async () => {
    await say(`document.body.innerHTML = "<h1>You can't join this video call</h1>\\n<p>Return to home screen</p>"`);
    await say('history.replaceState(null, "", "?authuser=secret")');
    const { text, shot } = await seePage(page);
    expect(text).toBe("meet.google.com/abc-defg-hij\nYou can't join this video call\nReturn to home screen");
    expect(Buffer.from(shot!, "base64").subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  });

  it("knows a no when it sees one", async () => {
    for (const [text, phase] of [
      ["Someone in the call denied your request to join", "denied"], ["You can’t join this video call", "blocked"], ["No one responded to your request to join the call", "no_answer"],
      ["Check your meeting code", "not_found"], ["You've been removed from the meeting", "removed"],
    ] as const) {
      await say(`document.body.innerHTML = ${JSON.stringify(`<h1>${text}</h1><button>Return to home screen</button>`)}`);
      expect((await lookAt(page)).phase).toBe(phase);
    }
  });
});
