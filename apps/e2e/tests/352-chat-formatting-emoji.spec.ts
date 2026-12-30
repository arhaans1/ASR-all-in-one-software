import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { db, eventually, newWorkspace, signInAdded, unique, uniquePhone } from "./helpers";

// Bold, italic, underline, strikethrough and the emoji picker in the chats (docs/COMM-HUB.md "Formatting", "Emoji").
const SHOTS = join(process.cwd(), "test-results", "chat-formatting");
mkdirSync(SHOTS, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`) });
const box = (page: Page) => page.getByRole("textbox", { name: "Message #General" });
const list = (page: Page) => page.getByTestId("comm-messages");
const select = (page: Page, from: number, to: number) => box(page).evaluate((el: HTMLTextAreaElement, [a, b]) => (el.focus(), el.setSelectionRange(a!, b!)), [from, to]);

test("chats: formatting and emojis, on both sides, in quotes and edits, plain everywhere else", async ({ page, browser }) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(20_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { agencyId, subAccountId } = await newWorkspace(page, "Format");
  const scripts: string[] = [];
  page.on("response", async (r) => {
    if (/\.js(\?|$)/.test(r.url()) && (await r.text().catch(() => "")).includes("grinning squinting face")) scripts.push(r.url());
  });

  // ── The Client Hub, agency side: shortcuts and buttons ──
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  await box(page).fill("Launch is tomorrow");
  await select(page, 10, 18);
  await page.keyboard.press("ControlOrMeta+b");
  await expect(box(page)).toHaveValue("Launch is *tomorrow*");
  await page.keyboard.press("ControlOrMeta+b");
  await expect(box(page)).toHaveValue("Launch is tomorrow");
  await page.keyboard.press("ControlOrMeta+i");
  await page.keyboard.press("ControlOrMeta+u");
  await expect(box(page)).toHaveValue("Launch is ___tomorrow___");
  // Undo goes back a step at a time, as with typing.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(box(page)).toHaveValue("Launch is _tomorrow_");
  const tools = page.getByRole("toolbar", { name: "Formatting" });
  await select(page, 0, 6);
  await tools.getByRole("button", { name: "Strikethrough" }).click();
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue("~Launch~ is _tomorrow_");
  // With nothing selected: a pair to type between, and out of it again.
  await box(page).press("End");
  await page.keyboard.type(" ");
  await tools.getByRole("button", { name: "Bold" }).click();
  await page.keyboard.type("at 5");
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.type(", __ok__? <img src=x onerror=alert(1)> 2*3*4");
  await expect(box(page)).toHaveValue("~Launch~ is _tomorrow_ *at 5*, __ok__? <img src=x onerror=alert(1)> 2*3*4");
  await shot(page, "composer");
  await box(page).press("Enter");
  const PLAIN = "Launch is tomorrow at 5, ok? <img src=x onerror=alert(1)> 2*3*4";
  const first = list(page).locator("article", { hasText: PLAIN }).first(); // the reply quotes it too
  await expect(first).toBeVisible();
  const looks = async (root: ReturnType<Page["locator"]>) => {
    await expect(root.locator("s", { hasText: /^Launch$/ })).toBeVisible();
    await expect(root.locator("em", { hasText: /^tomorrow$/ })).toBeVisible();
    await expect(root.locator("strong", { hasText: /^at 5$/ })).toBeVisible();
    await expect(root.locator("u", { hasText: /^ok$/ })).toBeVisible();
    await expect(root.locator("img[src='x']")).toHaveCount(0);
  };
  await looks(first);
  // Once it's saved (it shows before that), and in this chat only: a retry finds the first try's message too.
  const stored = await eventually(
    async () =>
      (await db<{ id: string; body_format: { k: string }[] }[]>`select m.id, m.body_format from comm_messages m join comm_conversations c on c.id = m.conversation_id where c.sub_account_id = ${subAccountId} and m.body = ${PLAIN}`)[0],
    "the saved message",
  );
  expect(stored.body_format.map((r) => r.k)).toEqual(["s", "i", "b", "u"]);

  // A message from before: its own stars stay.
  await db`insert into comm_messages (agency_id, conversation_id, topic_id, author_user_id, body) select agency_id, conversation_id, topic_id, author_user_id, 'Old *stars* and _lines_' from comm_messages where id = ${stored.id}`;

  // ── The emoji picker: loaded when it's opened, not before ──
  expect(scripts).toEqual([]);
  await box(page).fill("Nice  work");
  await select(page, 5, 5);
  const composer = page.locator("[data-chat-composer]").first();
  const size = await composer.boundingBox();
  const smiley = composer.getByRole("button", { name: "Emoji", exact: true });
  const picker = page.getByRole("dialog", { name: "Emojis" });
  await smiley.click();
  const search = picker.getByRole("searchbox", { name: "Search emojis" });
  await expect(search).toBeFocused();
  expect(scripts.length).toBeGreaterThan(0);
  expect(await composer.boundingBox()).toEqual(size);
  await shot(page, "emoji");
  // Clear of the message box, inside the same column.
  const [over, pill] = [(await picker.boundingBox())!, (await composer.locator("[data-message-box]").boundingBox())!];
  expect(pill.y - over.y - over.height).toBeGreaterThanOrEqual(6);
  await picker.getByRole("button", { name: "Skin tone: Yellow" }).click();
  await picker.getByRole("radio", { name: "Medium", exact: true }).click();
  await search.fill("thumbs up");
  await search.press("Enter");
  await expect(picker).toBeHidden();
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveValue("Nice 👍🏽 work");
  // Used last, on the next visit too; Escape closes it.
  await page.reload();
  await smiley.click();
  await expect(picker.getByRole("tab", { name: "Recently used" })).toHaveAttribute("aria-selected", "true");
  await expect(picker.locator("[data-emoji]")).toHaveText(["👍🏽"]);
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();

  // ── A quote, an edit ──
  await expect(list(page).getByText("Old *stars* and _lines_")).toBeVisible();
  await expect(list(page).locator("article", { hasText: "Old *stars*" }).locator("strong", { hasText: "stars" })).toHaveCount(0);
  await first.hover();
  await first.getByRole("button", { name: "Reply", exact: true }).click();
  await looks(composer);
  await box(page).fill("Got *it*");
  await box(page).press("Enter");
  const reply = list(page).locator("article", { hasText: "Got it" });
  await looks(reply);
  await expect(reply.locator("strong", { hasText: /^it$/ })).toBeVisible();
  await shot(page, "messages");
  await reply.hover();
  await reply.getByRole("button", { name: "Message options" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const edit = page.getByRole("textbox", { name: "Edit message" });
  await expect(edit).toHaveValue("Got *it*");
  await edit.evaluate((el: HTMLTextAreaElement) => (el.focus(), el.setSelectionRange(0, 3)));
  await page.keyboard.press("ControlOrMeta+u");
  await expect(edit).toHaveValue("__Got__ *it*");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(reply.locator("u", { hasText: /^Got$/ })).toBeVisible();
  await expect(reply.getByText(/^Edited · /)).toBeVisible();

  // Previews and search: plain text.
  await page.evaluate(() => (document.documentElement.dataset.theme = "dark"));
  await smiley.click();
  await expect(picker.locator("[data-emoji]").first()).toBeVisible();
  await shot(page, "emoji-dark");
  await page.mouse.click(700, 200);
  await expect(picker).toBeHidden();

  // ── A thread's narrow box ──
  await first.hover();
  await first.getByRole("button", { name: "Reply in thread" }).click();
  const thread = page.getByRole("complementary", { name: "Thread" });
  await thread.getByRole("button", { name: "Emoji", exact: true }).click();
  await thread.getByRole("tab", { name: "Food" }).click();
  await shot(page, "thread-dark");
  await thread.getByRole("button", { name: "pizza" }).click();
  await expect(thread.getByRole("textbox", { name: "Reply…" })).toHaveValue("🍕");

  // ── The client's side: Team Chat on a phone ──
  const email = `${unique("fay")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Add user" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Email").fill(email);
  await add.getByLabel("Phone number").fill(uniquePhone());
  await add.getByRole("button", { name: "Add to team" }).click();
  await expect(add).toBeHidden();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const fay = await ctx.newPage();
  await signInAdded(fay, "Fay Client", email);
  await fay.waitForURL(new RegExp(`/s/${subAccountId}`));
  await fay.goto(`/s/${subAccountId}/team-chat`);
  if (!(await box(fay).isVisible())) await fay.getByRole("link", { name: /General/ }).first().click();
  await looks(list(fay).locator("article", { hasText: PLAIN }).first());
  const bar = fay.locator("[data-chat-composer]").first();
  const fits = async () => {
    expect(await fay.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    // Every button is in the message box's own row.
    const bottoms = await bar.getByRole("button").evaluateAll((els) => els.filter((e) => e.closest("[data-emoji-picker]") === null && e.getBoundingClientRect().width > 0).map((e) => e.getBoundingClientRect().bottom));
    expect(Math.max(...bottoms) - Math.min(...bottoms)).toBeLessThanOrEqual(8);
  };
  await fits();
  await shot(fay, "phone");
  const phoneSize = await bar.boundingBox();
  await bar.getByRole("button", { name: "Emoji", exact: true }).tap();
  const sheet = fay.getByRole("dialog", { name: "Emojis" });
  await expect(sheet.locator("[data-emoji]").first()).toBeVisible();
  await expect(sheet.getByRole("searchbox")).not.toBeFocused(); // no keyboard over the emojis
  expect(await bar.boundingBox()).toEqual(phoneSize);
  const at = (await sheet.boundingBox())!;
  expect(at.x).toBeGreaterThanOrEqual(0);
  expect(at.x + at.width).toBeLessThanOrEqual(390);
  expect(at.y).toBeGreaterThanOrEqual(0);
  await shot(fay, "phone-emoji");
  // It stays open for more.
  await sheet.getByRole("button", { name: "grinning face", exact: true }).tap();
  await sheet.getByRole("button", { name: "beaming face with smiling eyes" }).tap();
  await expect(box(fay)).toHaveValue("😀😁");
  await expect(sheet).toBeVisible();
  await fits();
  // Also at the height a keyboard leaves.
  await fay.setViewportSize({ width: 390, height: 420 });
  expect((await sheet.boundingBox())!.y).toBeGreaterThanOrEqual(0);
  await shot(fay, "phone-emoji-short");
  await fay.setViewportSize({ width: 390, height: 844 });
  await list(fay).tap({ position: { x: 380, y: 5 } });
  await expect(sheet).toBeHidden();
  await box(fay).fill("Thanks team");
  await select(fay, 0, 6);
  await bar.getByRole("button", { name: "Formatting" }).tap();
  await bar.getByRole("button", { name: "Italic" }).tap();
  await expect(box(fay)).toHaveValue("_Thanks_ team");
  await bar.getByRole("button", { name: "Send", exact: true }).tap();
  await expect(list(fay).locator("em", { hasText: /^Thanks$/ })).toBeVisible();
  await ctx.close();

  // The agency's list of clients shows it as plain text.
  await page.goto(`/agency/${agencyId}/chat`);
  await expect(page.getByRole("region", { name: "Client accounts" }).getByText(/Thanks team/)).toBeVisible();
  await expect(page.getByText("_Thanks_")).toHaveCount(0);
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  await expect(list(page).locator("em", { hasText: /^Thanks$/ })).toBeVisible();
});
