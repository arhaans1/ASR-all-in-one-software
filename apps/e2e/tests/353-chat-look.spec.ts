import { expect, test, type Locator, type Page } from "@playwright/test";
import { chatSeed, photo } from "./chat-seed";
import { db, signInAdded } from "./helpers";

// How chats look (docs/COMM-HUB.md "How messages look", "The message box"): bubbles, groups, dates, unread messages and the
// message box, on a computer and on phones of 390 and 320 px, in light and dark mode.
const list = (p: Page) => p.getByTestId("comm-messages");
const row = (p: Page, text: string) => list(p).locator("article", { hasText: text }).first();
const bubble = (p: Page, text: string) => row(p, text).locator("[data-comm-bubble]");
const at = async (l: Locator) => (await l.boundingBox())!;
const color = (l: Locator) => l.evaluate((el) => getComputedStyle(el).backgroundColor);

test("chats look like WhatsApp: bubbles, groups, dates, unread messages and the message box, on phones and in dark mode", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const s = await chatSeed(page, "Look");
  const url = `/agency/${s.agencyId}/chat?c=${s.subAccountId}`;
  await page.goto(url);
  await expect(row(page, "Good morning team!")).toBeVisible();

  // ── Groups: the name and picture once, 2 px apart; more before the next group ──
  await expect(row(page, "Good morning team!").getByText("Priya Nair")).toBeVisible();
  const second = row(page, "Is the new landing page ready");
  await expect(second).toHaveAttribute("data-grouped", "true");
  await expect(second.locator("[data-person]")).toHaveCount(0);
  await expect(second.locator(".sr-only", { hasText: "Priya Nair" })).toHaveCount(1); // still said by a screen reader
  const [a, b] = [await at(bubble(page, "Good morning team!")), await at(bubble(page, "Is the new landing page ready"))];
  expect(b.x).toBeCloseTo(a.x, 0);
  expect(b.y - a.y - a.height).toBeGreaterThanOrEqual(1);
  expect(b.y - a.y - a.height).toBeLessThanOrEqual(4);
  const mine = await at(bubble(page, "Morning Priya"));
  expect(mine.y - b.y - b.height).toBeGreaterThanOrEqual(8);
  // Mine on the right, without my name, tinted although the brand is black.
  // The whole chat is used, however wide: 5% of it (24 to 64px) is free on each side, for the messages and the message box.
  for (const width of [2200, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const pane = await at(list(page));
    const side = Math.min(64, Math.max(24, pane.width * 0.05));
    const [own, pic, box] = [await at(bubble(page, "Morning Priya")), await at(row(page, "Good morning team!").locator("[data-person]").first()), await at(page.locator("[data-chat-composer] > div").first())];
    expect(Math.abs(pane.x + pane.width - own.x - own.width - side), `${width}: mine, right`).toBeLessThanOrEqual(16); // a scrollbar's width
    expect(Math.abs(pic.x - pane.x - side), `${width}: theirs, left`).toBeLessThanOrEqual(2);
    expect(Math.abs(box.x - pane.x - side), `${width}: message box`).toBeLessThanOrEqual(2);
    expect(Math.abs(box.width - pane.width + 2 * side), `${width}: message box`).toBeLessThanOrEqual(2);
    // Long ones stop at about 65% of the chat; short ones are as wide as their text.
    const long = (await at(bubble(page, "All 14 videos"))).width / pane.width;
    expect(long, `${width}: long`).toBeLessThanOrEqual(0.68);
    if (width === 1440) expect(long, `${width}: long`).toBeGreaterThan(0.55);
    expect((await at(bubble(page, "Done"))).width, `${width}: short`).toBeLessThan(200);
  }
  await expect(row(page, "Morning Priya").locator("[data-person]")).toHaveCount(0);
  const [r, , bl] = (await color(bubble(page, "Morning Priya"))).match(/[\d.]+/g)!.map(Number);
  expect(bl! - r!).toBeGreaterThan(0.05);
  // Short ones have the time on the text's line.
  expect((await at(bubble(page, "Done"))).height).toBeLessThanOrEqual(38);
  // An emoji alone: large, without a bubble.
  await expect(list(page).locator('[data-big-emoji="1"]')).toHaveText("👍");
  expect(await list(page).locator('[data-big-emoji="1"]').evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThan(40);
  await expect(list(page).locator('[data-comm-bubble][data-kind="bare"]')).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

  // ── The message box: everything inside, and the same size whatever is open ──
  const composer = page.locator("[data-chat-composer]").first();
  const box = page.getByRole("textbox", { name: "Message #General" });
  const pill = await at(composer.locator("[data-message-box]"));
  for (const name of ["Attach files", "Emoji", "Voice typing"]) {
    const tool = await at(composer.getByRole("button", { name, exact: name !== "Voice typing" }).first());
    expect(tool.x, name).toBeGreaterThanOrEqual(pill.x);
    expect(tool.x + tool.width, name).toBeLessThanOrEqual(pill.x + pill.width);
  }
  const send = await at(composer.getByRole("button", { name: "Send" }));
  expect(send.width).toBeCloseTo(send.height, 0);
  await box.fill("Typing something");
  expect(await at(composer.locator("[data-message-box]"))).toEqual(pill);
  await box.fill("");

  // A picture with nothing said: the time is on it, and its size is known before it loads.
  await page.locator('input[type="file"]').first().setInputFiles([{ name: "banner.png", mimeType: "image/png", buffer: photo() }]);
  await composer.getByRole("button", { name: "Send" }).click();
  const picture = list(page).locator('[data-comm-bubble][data-kind="picture"]');
  await expect(picture.locator("img")).toBeVisible({ timeout: 20_000 });
  const [img, meta] = [await at(picture.locator("img")), await at(picture.locator("[data-comm-meta]"))];
  expect(meta.y + meta.height).toBeLessThan(img.y + img.height);
  expect(img.width / img.height).toBeCloseTo(1.5, 1);

  // ── Unread messages, for one who was here before ──
  const readBefore = () => db`insert into comm_reads (user_id, topic_id, conversation_id, last_read_at) values (${s.ids.priya}, ${s.topic}, ${s.conversation}, now())
    on conflict (user_id, topic_id) do update set last_read_at = excluded.last_read_at`;
  await readBefore();
  await s.say("dev", null, "Fresh from the studio");
  await s.say("me", null, "And one more");
  // Short ones that just fit with their time on the narrowest phone: hers, and one from someone else (with their name over it).
  await s.say("priya", 95, "Test: redesign check 1");
  await s.say("me", 98, "Test: redesign check 2");
  // A long day, to scroll through.
  for (let i = 0; i < 12; i++) await s.say("dev", 100 + i * 6, `Older note ${i}`);

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const priya = await ctx.newPage();
  await signInAdded(priya, "Priya Nair", s.emails.priya);
  await priya.waitForURL(new RegExp(`/s/${s.subAccountId}`));
  await priya.goto(`/s/${s.subAccountId}/team-chat`);
  const words = priya.getByRole("textbox", { name: "Message #General" });
  if (!(await words.isVisible())) await priya.getByRole("link", { name: /General/ }).first().click();
  const divider = priya.getByRole("separator", { name: "2 unread messages" });
  await expect(divider).toBeVisible();
  // Measured again if the chat was still going to its bottom between two of them.
  await expect(async () => {
    expect((await at(divider)).y).toBeLessThan((await at(bubble(priya, "Fresh from the studio"))).y);
    expect((await at(divider)).y).toBeGreaterThan((await at(list(priya).locator('[data-kind="picture"]'))).y);
  }).toPass({ timeout: 10_000 });

  // ── Phones, in both themes: nothing wider than the screen, bubbles up to ~78%, one row in the message box ──
  const canvas = new Set<string>();
  for (const theme of ["light", "dark"])
    for (const width of [390, 320]) {
      const name = `${theme} ${width}`;
      await priya.setViewportSize({ width, height: 700 });
      await priya.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      expect(await priya.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(width);
      expect(await list(priya).evaluate((el) => el.scrollWidth - el.clientWidth), name).toBeLessThanOrEqual(0);
      const widths = await list(priya).locator("[data-comm-bubble]").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width));
      expect(Math.max(...widths), name).toBeLessThanOrEqual(width * (width < 360 ? 0.85 : 0.8));
      // On both sides, the time is on the short text's own line.
      for (const text of ["Test: redesign check 1", "Test: redesign check 2"]) {
        const [line, time] = [await at(bubble(priya, text).getByText(text)), await at(bubble(priya, text).locator("[data-comm-meta]"))];
        expect(line.height, `${name}: the time beside "${text}"`).toBeLessThanOrEqual(28);
        expect(time.y, name).toBeLessThan(line.y + 21);
      }
      const buttons = await priya.locator("[data-chat-composer]").first().getByRole("button").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).filter((r) => r.width).map((r) => [r.left, r.right, r.bottom]));
      expect(Math.max(...buttons.map((x) => x[1]!)), name).toBeLessThanOrEqual(width);
      expect(Math.max(...buttons.map((x) => x[2]!)) - Math.min(...buttons.map((x) => x[2]!)), name).toBeLessThanOrEqual(8);
      expect((await at(words)).width, name).toBeGreaterThan(90);
      const [own, other, behind] = [await color(bubble(priya, "Good morning team!")), await color(bubble(priya, "Fresh from the studio")), await color(list(priya).locator(".."))];
      expect(new Set([own, other, behind]).size, name).toBe(3);
      canvas.add(behind);
    }
  expect(canvas.size).toBe(2);

  // The day stays at the top while its messages scroll past.
  await priya.setViewportSize({ width: 390, height: 844 });
  await list(priya).evaluate((el) => (el.scrollTop = 500));
  const day = list(priya).locator("[data-comm-date]", { hasText: "Yesterday" });
  await expect(day).toBeInViewport();
  // On its own row in the canvas' colour, as wide as the list: wherever it stops, no message is behind the date.
  for (const width of [390, 320]) {
    await priya.setViewportSize({ width, height: 700 });
    for (const top of [480, 497, 514, 531, 548]) {
      await list(priya).evaluate((el, y) => (el.scrollTop = y), top);
      const [dayRow, box] = [await at(day), await at(list(priya))];
      expect(dayRow.y, `${width} ${top}`).toBeCloseTo(box.y, 0);
      expect([dayRow.x, dayRow.width]).toEqual([box.x, box.width]);
      expect(await day.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(await color(list(priya).locator("..")));
    }
  }
  await priya.setViewportSize({ width: 390, height: 844 });

  // Formatting on a phone: its own button, over the messages.
  await words.fill("Great work");
  await words.evaluate((el: HTMLTextAreaElement) => (el.focus(), el.setSelectionRange(0, 5)));
  const phoneBox = priya.locator("[data-chat-composer]").first();
  const size = await at(phoneBox);
  await phoneBox.getByRole("button", { name: "Formatting" }).tap();
  await phoneBox.locator("[data-format-strip]").getByRole("button", { name: "Bold" }).tap();
  await expect(words).toHaveValue("*Great* work");
  expect(await at(phoneBox)).toEqual(size);
  // Writing back takes the unread line away.
  await phoneBox.getByRole("button", { name: "Send" }).tap();
  await expect(bubble(priya, "Great work")).toBeVisible();
  await expect(divider).toHaveCount(0);

  // ── A direct message: no names over the messages, only for screen readers ──
  await page.goto(`${url}&dm=${s.ids.priya}`);
  await page.getByRole("textbox", { name: /^Message / }).fill("Just us two");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(bubble(page, "Just us two")).toBeVisible();
  await priya.goto(`/s/${s.subAccountId}/team-chat?dm=${s.ids.me}`);
  const dm = row(priya, "Just us two");
  await expect(dm).toBeVisible();
  await expect(dm.locator("[data-comm-bubble] [data-person]")).toHaveCount(0);
  await expect(dm.locator(".sr-only").first()).toHaveText(/\S/);
  await ctx.close();
});
