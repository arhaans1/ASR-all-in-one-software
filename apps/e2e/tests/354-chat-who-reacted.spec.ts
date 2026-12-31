import { expect, test, type Locator, type Page } from "@playwright/test";
import { chatSeed } from "./chat-seed";
import { db, signInAdded } from "./helpers";

// Pressing the emojis under a message shows who reacted and never adds yours (docs/COMM-HUB.md "Reactions"): a popover on a
// computer, a sheet from the bottom on phones of 390 and 320 px, in light and dark mode, in chats, direct messages and threads.
const list = (p: Page) => p.getByTestId("comm-messages");
const row = (p: Page, text: string) => list(p).locator("article", { hasText: text }).first();
const panel = (p: Page) => p.getByRole("dialog", { name: "Who reacted" });
/** Where the panel is once it has opened (it grows a little as it does). */
const placed = async (p: Page) => {
  await panel(p).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  return (await panel(p).boundingBox())!;
};
const chip = (p: Page, text: string, emoji: string) => row(p, text).locator(`[data-reaction="${emoji}"]`);

test("the emojis under a message show who reacted; your own row takes yours back", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const s = await chatSeed(page, "Reacted"); // "Morning Priya": 🎉 from Priya and Dev, 👍 from Dev
  const mineIn = async (user: string) => (await db<{ emoji: string }[]>`select emoji from comm_reactions where conversation_id = ${s.conversation} and user_id = ${user} order by emoji`).map((r) => r.emoji);
  await page.goto(`/agency/${s.agencyId}/chat?c=${s.subAccountId}`);
  const party = chip(page, "Morning Priya", "🎉");
  await expect(party).toHaveText(/🎉\s*2/);

  // ── A computer: a popover at the emoji, and nothing is added ──
  await party.click();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByRole("tab")).toHaveText([/^All 3$/, /^🎉 2$/, /^👍 1$/]);
  await expect(panel(page).getByRole("listitem")).toHaveText([/Priya Nair.*🎉/, /Dev Malhotra.*🎉/, /Dev Malhotra.*👍/]);
  const [box, from] = [await placed(page), (await party.boundingBox())!];
  expect(box.width).toBeCloseTo(320, 0);
  expect(Math.min(Math.abs(box.y - from.y - from.height), Math.abs(from.y - box.y - box.height))).toBeLessThanOrEqual(10);
  expect(box.x + box.width).toBeLessThanOrEqual(1440);
  expect(await mineIn(s.ids.me)).toEqual([]);

  // ── Only with the keyboard: arrows change tabs, Tab stays inside, Escape goes back to the emoji ──
  await expect(panel(page).getByRole("tab", { name: "All 3" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(panel(page).getByRole("tab", { name: "👍 1" })).toBeFocused();
  await expect(panel(page).getByRole("tab", { name: "👍 1" })).toHaveAttribute("aria-selected", "true");
  await expect(panel(page).getByRole("listitem")).toHaveText([/Dev Malhotra.*👍/]);
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("Tab");
    expect(await panel(page).evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(panel(page)).toHaveCount(0);
  await expect(party).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeVisible();
  await placed(page);
  await page.mouse.click(700, 20); // beside it
  await expect(panel(page)).toHaveCount(0);

  // ── Adding is the message's own React; my row, first, takes it back ──
  await row(page, "Morning Priya").hover();
  await row(page, "Morning Priya").getByRole("button", { name: "Add a reaction" }).click();
  await page.locator("[data-reaction-picker]").getByText("👍", { exact: true }).click();
  await expect(chip(page, "Morning Priya", "👍")).toHaveText(/👍\s*2/);
  await expect.poll(() => mineIn(s.ids.me)).toEqual(["👍"]);
  await chip(page, "Morning Priya", "👍").click();
  await expect(panel(page).getByRole("listitem").first()).toContainText("Tap to remove");
  await expect(panel(page).getByText("Tap to remove")).toHaveCount(1);
  await panel(page).getByRole("button", { name: /^You/ }).click();
  await expect(panel(page)).toHaveCount(0);
  await expect(chip(page, "Morning Priya", "👍")).toHaveText(/👍\s*1/);
  await expect(chip(page, "Morning Priya", "👍")).toBeFocused();
  await expect.poll(() => mineIn(s.ids.me)).toEqual([]);

  // ── A thread, where mine is the only one: the focus goes to the message ──
  await page.getByRole("button", { name: "2 replies" }).click();
  const thread = page.locator("aside", { has: page.getByRole("heading", { name: "Thread" }) });
  const reply = thread.locator("article", { hasText: "Sending them now" });
  await reply.hover();
  await reply.getByRole("button", { name: "Add a reaction" }).click();
  await page.locator("[data-reaction-picker]").getByText("🙏", { exact: true }).click();
  await reply.locator('[data-reaction="🙏"]').click();
  const inside = await placed(page);
  expect(inside.x + inside.width).toBeLessThanOrEqual(1440);
  await panel(page).getByRole("button", { name: /^You/ }).click();
  await expect(reply.locator("[data-reaction]")).toHaveCount(0);
  await expect(reply).toBeFocused();

  // ── The next message's buttons don't lie over the emojis: in the thread, and in a narrow window with a mouse ──
  /** Hovers the message under `above`, then goes up from it: the emoji on `above` is what's there, and pressing it works. */
  const pressPast = async (above: Locator, emoji: string) => {
    const [next, on] = [above.locator("xpath=following-sibling::article[1]"), above.locator(`[data-reaction="${emoji}"]`)];
    await next.locator("[data-comm-bubble]").hover();
    const buttons = next.locator("[data-comm-actions]");
    await expect(buttons).toHaveCSS("opacity", "1");
    const [a, b, own] = [(await on.boundingBox())!, (await buttons.boundingBox())!, (await next.locator("[data-comm-bubble]").boundingBox())!];
    expect(b.y).toBeGreaterThanOrEqual(a.y + a.height);
    expect(b.y).toBeCloseTo(own.y, 0);
    await page.mouse.click(a.x + a.width / 2, a.y + a.height - 3);
    await expect(panel(page)).toBeVisible();
    await placed(page);
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
  };
  const [first] = await db<{ id: string }[]>`select r.id from comm_messages r join comm_messages p on p.id = r.parent_id where r.conversation_id = ${s.conversation} order by r.created_at limit 1`;
  const top = thread.locator(`[data-message-id="${first!.id}"]`);
  await top.hover();
  await top.getByRole("button", { name: "Add a reaction" }).click();
  await page.locator("[data-reaction-picker]").getByText("🙏", { exact: true }).click();
  await pressPast(top, "🙏");
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`/agency/${s.agencyId}/chat?c=${s.subAccountId}`);
  await expect(party).toBeVisible();
  await pressPast(row(page, "Morning Priya"), "👍");
  await page.setViewportSize({ width: 1440, height: 900 });

  // ── Phones, both themes: a sheet across the bottom ──
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const priya = await ctx.newPage();
  await signInAdded(priya, "Priya Nair", s.emails.priya);
  await priya.waitForURL(new RegExp(`/s/${s.subAccountId}`));
  await priya.goto(`/s/${s.subAccountId}/team-chat`);
  const words = priya.getByRole("textbox", { name: "Message #General" });
  if (!(await words.isVisible())) await priya.getByRole("link", { name: /General/ }).first().click();
  const colors = new Set<string>();
  for (const theme of ["light", "dark"])
    for (const width of [390, 320]) {
      const name = `${theme} ${width}`;
      await priya.setViewportSize({ width, height: 700 });
      await priya.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
      await chip(priya, "Morning Priya", "👍").tap(); // Dev's only: mine isn't added
      await expect(panel(priya).getByRole("tab"), name).toHaveText([/^All 3$/, /^🎉 2$/, /^👍 1$/]);
      await expect(panel(priya).getByRole("listitem").first(), name).toHaveText(/YouTap to remove🎉/);
      const sheet = await placed(priya);
      expect([sheet.x, sheet.width, Math.round(sheet.y + sheet.height)], name).toEqual([0, width, 700]);
      expect(await priya.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(width);
      for (const el of await panel(priya).locator("button").all()) expect((await el.boundingBox())!.height, name).toBeGreaterThanOrEqual(32);
      // The tabs keep off the screen's edge, and the focus ring stays inside its tab.
      const all = panel(priya).getByRole("tab", { name: "All 3" });
      expect((await all.boundingBox())!.x, name).toBeGreaterThanOrEqual(16);
      expect(await all.evaluate((el) => getComputedStyle(el).outlineOffset), name).toBe("-4px");
      colors.add(await panel(priya).evaluate((el) => getComputedStyle(el).backgroundColor));
      await priya.touchscreen.tap(width / 2, 60); // over the dimmed page
      await expect(panel(priya), name).toHaveCount(0);
    }
  expect(colors.size).toBe(2);
  expect(await mineIn(s.ids.priya)).toEqual(["🎉"]);
  await chip(priya, "Morning Priya", "🎉").tap();
  await panel(priya).getByRole("tab", { name: "🎉 2" }).tap();
  await panel(priya).getByRole("button", { name: /^You/ }).tap();
  await expect(chip(priya, "Morning Priya", "🎉")).toHaveText(/🎉\s*1/);
  await expect.poll(() => mineIn(s.ids.priya)).toEqual([]);
  // It reaches the other side by itself.
  await expect(party).toHaveText(/🎉\s*1/, { timeout: 20_000 });

  // ── A direct message ──
  await page.goto(`/agency/${s.agencyId}/chat?c=${s.subAccountId}&dm=${s.ids.priya}`);
  await page.getByRole("textbox", { name: /^Message / }).fill("Just us two");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await priya.goto(`/s/${s.subAccountId}/team-chat?dm=${s.ids.me}`);
  await expect(row(priya, "Just us two")).toBeVisible();
  await expect(row(page, "Just us two")).not.toHaveAttribute("aria-busy", "true");
  await row(page, "Just us two").hover();
  await row(page, "Just us two").getByRole("button", { name: "Add a reaction" }).click();
  await page.locator("[data-reaction-picker]").getByText("🔥", { exact: true }).click();
  await chip(priya, "Just us two", "🔥").tap({ timeout: 30_000 });
  await expect(panel(priya).getByRole("listitem")).toHaveCount(1);
  await expect(panel(priya).getByText("Tap to remove")).toHaveCount(0);
  await expect(chip(priya, "Just us two", "🔥")).toHaveText(/🔥\s*1/);
  await ctx.close();
});
