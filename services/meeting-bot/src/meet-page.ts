import type { Page } from "playwright-core";

/**
 * Everything that knows what Google Meet's page looks like. Google changes it without notice: when joining, names or
 * leaving stop working, this is the file to fix (docs/NOTETAKER.md "When Google changes Meet"). It goes by the page's English
 * labels and roles (Meet is opened in English) rather than its generated class names wherever it can.
 */

export type MeetPhase = "loading" | "prejoin" | "waiting" | "in_call" | "denied" | "blocked" | "no_answer" | "not_found" | "sign_in" | "removed" | "ended";
export type MeetView = {
  phase: MeetPhase;
  /** Names on people's tiles; null when the page shows no tiles we recognise. */
  people: string[] | null;
  captions: { key: string; name: string; text: string }[];
  captionsOn: boolean;
  /** The page asks for a name, as it does of people who aren't signed in. */
  guest: boolean;
  /** Names whose microphone mark is moving. */
  speaking: string[];
};

/** Runs inside the page: must not use anything from outside itself. */
function readPage(): MeetView {
  const w = window as unknown as { __asrMarks?: WeakMap<Element, string>; __asrKeys?: WeakMap<Element, string>; __asrKey?: number };
  const marks = (w.__asrMarks ??= new WeakMap());
  const keys = (w.__asrKeys ??= new WeakMap());
  const text = (document.body?.innerText ?? "").slice(0, 20_000);
  const has = (r: RegExp) => r.test(text);
  const label = (r: RegExp) => [...document.querySelectorAll("button[aria-label], [role=button][aria-label]")].find((b) => r.test(b.getAttribute("aria-label") ?? ""));
  const button = (r: RegExp) => [...document.querySelectorAll("button, [role=button]")].some((b) => r.test((b.textContent ?? "").trim()));

  const nameBox = !!document.querySelector('input[aria-label="Your name"]');
  const leave = !!label(/^leave call$/i);
  let phase: MeetPhase = "loading";
  if (location.hostname === "accounts.google.com") phase = "sign_in";
  else if (!leave && has(/you('|’)ve been removed from the (meeting|call)/i)) phase = "removed";
  else if (!leave && has(/denied your request to join/i)) phase = "denied";
  // Google itself says no, before anyone in the meeting is asked.
  else if (!leave && has(/you can('|’)t join this (video )?(call|meeting)/i)) phase = "blocked";
  else if (!leave && has(/no one responded to your request/i)) phase = "no_answer";
  else if (!leave && has(/(check your meeting code|invalid video call name|meeting code has expired|couldn('|’)t find the meeting)/i)) phase = "not_found";
  else if (!leave && has(/(you left the (meeting|call)|the (meeting|call) (has )?ended|return to home screen|call ended)/i)) phase = "ended";
  else if (has(/(asking to (be let in|join)|wait until a meeting host brings you|someone will let you in|you('|’)ll join the call when)/i)) phase = "waiting";
  else if (leave) phase = "in_call";
  else if (button(/^(ask to join|join now|join anyway|join here too)/i) || nameBox) phase = "prejoin";
  else if (has(/(sign in to join|must be signed in)/i)) phase = "sign_in";

  // People's tiles: each has the person's id, their name in a "don't translate" element, and a microphone mark that changes
  // its look while they speak.
  const tiles = new Map<string, Element>();
  for (const t of document.querySelectorAll("[data-participant-id]")) if (!t.parentElement?.closest("[data-participant-id]")) tiles.set(t.getAttribute("data-participant-id")!, t);
  const nameOf = (t: Element) => {
    const el = t.querySelector(".notranslate");
    const own = t.querySelector("[data-self-name]");
    const given = (own?.getAttribute("data-self-name") ?? "").trim();
    return (given && !/^you$/i.test(given) ? given : (el?.textContent ?? own?.textContent ?? "")).trim();
  };
  const people: string[] = [];
  const speaking: string[] = [];
  for (const t of tiles.values()) {
    const name = nameOf(t);
    if (!name) continue;
    if (!people.includes(name)) people.push(name);
    const mark = t.querySelector('[jsname="QgSmzd"], [data-audio-level]');
    if (!mark) continue;
    const look = `${mark.className}|${mark.getAttribute("data-audio-level") ?? ""}`;
    if (marks.has(mark) && marks.get(mark) !== look && !speaking.includes(name)) speaking.push(name);
    marks.set(mark, look);
  }

  // Captions: a region named "Captions" with a block for each run of speech: a photo, the name, then the words.
  const region = document.querySelector('[role="region"][aria-label*="aptions"]');
  const captions: MeetView["captions"] = [];
  if (region) {
    // Each block goes by its photo: with only one block, the climb below ends at an element later ones share.
    const blocks = new Map<Element, Element>();
    for (const img of region.querySelectorAll("img")) {
      let b: Element = img;
      while (b.parentElement && b.parentElement !== region && b.parentElement.querySelectorAll("img").length === 1) b = b.parentElement;
      blocks.set(img, b);
    }
    for (const [img, b] of [...blocks].slice(-4)) {
      const words: string[] = [];
      const walk = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.textContent?.trim()) words.push(n.textContent.trim());
      const name = words.shift();
      if (!name) continue;
      if (!keys.has(img)) keys.set(img, String((w.__asrKey = (w.__asrKey ?? 0) + 1)));
      const said = words.join(" ");
      captions.push({ key: keys.get(img)!, name, text: `${said.length}:${said.slice(-60)}` });
    }
  }
  return { phase, people: tiles.size ? people : null, captions, captionsOn: !!label(/turn off captions/i) || !!region, guest: nameBox, speaking };
}

export const lookAt = (page: Page): Promise<MeetView> => page.evaluate(readPage);

const tap = async (page: Page, name: RegExp) => {
  const b = page.getByRole("button", { name }).first();
  if (!(await b.isVisible().catch(() => false))) return false;
  return b.click({ timeout: 3_000 }).then(() => true, () => false);
};

/** One step towards being in the call: closes what's in the way, types the name and asks to join. True once it asked. */
export async function stepIn(page: Page, name: string): Promise<boolean> {
  if (new URL(page.url()).hostname === "consent.google.com") await tap(page, /^(reject all|accept all)$/i);
  await tap(page, /^continue without microphone and camera$/i);
  await tap(page, /^(got it|dismiss|close)$/i);
  // No camera or microphone is given to the page; should it have them on anyway, they're turned off first.
  await tap(page, /^turn off microphone/i);
  await tap(page, /^turn off camera/i);
  const box = page.getByRole("textbox", { name: /your name/i }).first();
  if (await box.isVisible().catch(() => false)) {
    if ((await box.inputValue().catch(() => "")) !== name) {
      // Key by key and asking a moment later, as a person would.
      await box.fill("", { timeout: 3_000 }).catch(() => undefined);
      await box.pressSequentially(name, { delay: 60, timeout: 15_000 }).catch(() => undefined);
      return false;
    }
  }
  return tap(page, /^(ask to join|join now|join anyway|join here too)/i);
}

export async function turnOnCaptions(page: Page): Promise<void> {
  await tap(page, /^(got it|dismiss|close)$/i);
  await tap(page, /^turn on captions/i);
}

/** Tells everyone in the chat. Meetings may have the chat off: then the bot's name on its tile is the notice. */
export async function sayInChat(page: Page, message: string): Promise<void> {
  if (!(await tap(page, /^chat with everyone/i))) return;
  const box = page.getByRole("textbox", { name: /send a message/i }).first();
  await box.fill(message, { timeout: 5_000 }).then(() => box.press("Enter"), () => undefined);
  await page.waitForTimeout(500);
  await tap(page, /^chat with everyone/i);
}

/** What the page says and looks like, for when joining didn't work: never more than a short text and a small picture. */
export async function seePage(page: Page): Promise<{ text: string; shot: string | null }> {
  const said = await within(page.evaluate(() => `${document.title}\n${document.body?.innerText ?? ""}`), 5_000).catch(() => "(the page doesn't answer)");
  const at = (() => {
    try {
      const u = new URL(page.url());
      return u.host + u.pathname;
    } catch {
      return page.url().slice(0, 80);
    }
  })();
  const shot = await page.screenshot({ type: "jpeg", quality: 60, timeout: 10_000 }).then((b) => (b.length < 1_000_000 ? b.toString("base64") : null), () => null);
  return { text: `${at}\n${said.replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim()}`.slice(0, 3_000), shot };
}
const within = <T>(p: Promise<T>, ms: number): Promise<T> => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("too slow")), ms).unref())]);

export const leaveCall = (page: Page) => tap(page, /^leave call$/i);
