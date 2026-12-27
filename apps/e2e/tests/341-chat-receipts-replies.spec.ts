import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { createInviteLink, db, newWorkspace, signUp, unique } from "./helpers";

// Team Chat and the Client Hub (docs/COMM-HUB.md "Online and last seen", "Ticks and message info", "Quoted replies", "On a
// phone"): the owner on a desktop, the client on a phone. Ticks go from sent to delivered to read, Message info says who
// read it, a long press opens emojis and actions, a swipe quotes, a tapped quote goes to the original, and people show as
// Online or Last seen. Screenshots go to test-results/chat-receipts/.
const SHOTS = join(process.cwd(), "test-results", "chat-receipts");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`) });
const row = (p: Page, text: string) => p.getByTestId("comm-messages").locator("article", { hasText: text });

async function client(page: Page, browser: Browser, subAccountId: string, name: string) {
  const email = `${unique("cara")}@e2e.test`;
  const path = await createInviteLink(page, subAccountId, email);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  await signUp(p, name, email);
  await p.goto(path);
  await p.getByRole("button", { name: "Accept invitation" }).click();
  await p.waitForURL(new RegExp(`/s/${subAccountId}`));
  return { page: p, id: (await db<{ id: string }[]>`select id from auth.users where email = ${email}`)[0]!.id };
}

/** Real touches (pointer events of type touch, with the browser's own scrolling and long-press handling). */
async function finger(p: Page) {
  const cdp = await p.context().newCDPSession(p);
  const send = (type: "touchStart" | "touchMove" | "touchEnd", points: { x: number; y: number }[]) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  const middle = async (el: Locator) => {
    const b = (await el.boundingBox())!;
    return { x: b.x + Math.min(b.width / 2, 60), y: b.y + b.height / 2 };
  };
  return {
    async hold(el: Locator, ms = 550) {
      await send("touchStart", [await middle(el)]);
      await p.waitForTimeout(ms);
      await send("touchEnd", []);
    },
    async drag(el: Locator, dx: number, dy = 0) {
      const at = await middle(el);
      await send("touchStart", [at]);
      for (let i = 1; i <= 8; i++) {
        await send("touchMove", [{ x: at.x + (dx * i) / 8, y: at.y + (dy * i) / 8 }]);
        await p.waitForTimeout(16);
      }
      // Rests before lifting, as a finger does: lifted at full speed Chrome starts a fling, which swallows the next tap.
      await p.waitForTimeout(120);
      await send("touchEnd", []);
    },
  };
}

test("ticks, message info, quoted replies, touch actions, and Online / Last seen", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Presence goes straight to Supabase, never through one of our functions.
  const direct = new Set<string>();
  page.on("request", (r) => /\/rest\/v1\/rpc\//.test(r.url()) && direct.add(r.url().split("/").at(-1)!));
  await page.setViewportSize({ width: 1280, height: 900 });
  const { agencyId, subAccountId } = await newWorkspace(page, "Ticked");
  const [owner] = await db<{ user_id: string }[]>`select user_id from memberships where agency_id = ${agencyId} and sub_account_id is null limit 1`;
  const cara = await client(page, browser, subAccountId, "Cara Client");
  const base = `/s/${subAccountId}/team-chat`;

  // ── Sent, delivered, read ──
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  const box = page.getByRole("textbox", { name: "Message #General" });
  const say = async (text: string) => {
    await box.fill(text);
    await box.press("Enter");
    await expect(row(page, text).locator("[data-tick]")).toBeVisible();
  };
  await say("Launch is on Friday");
  const tick = (text: string) => row(page, text).locator("[data-tick]");
  await expect(tick("Launch is on Friday")).toHaveAttribute("data-tick", "sent");
  // Another Team Chat page: the message reached her, she hasn't read it.
  await cara.page.goto(`${base}?view=messages`);
  await expect(tick("Launch is on Friday")).toHaveAttribute("data-tick", "delivered", { timeout: 75_000 });
  await cara.page.goto(base);
  await expect(row(cara.page, "Launch is on Friday")).toBeVisible();
  await expect(tick("Launch is on Friday")).toHaveAttribute("data-tick", "read", { timeout: 30_000 });
  await expect(tick("Launch is on Friday")).toHaveAttribute("aria-label", "Read");
  // Someone else's message has no ticks.
  await expect(row(cara.page, "Launch is on Friday").locator("[data-tick]")).toHaveCount(0);

  // ── A long press on the phone: emojis and actions ──
  const touch = await finger(cara.page);
  const theirs = row(cara.page, "Launch is on Friday");
  await expect(theirs.locator("[data-comm-actions]")).toBeHidden();
  await touch.hold(theirs.getByText("Launch is on Friday"));
  const menu = cara.page.getByRole("menu", { name: "Message actions" });
  await expect(menu).toBeVisible();
  for (const name of ["Reply", "Reply in thread", "Copy text"]) await expect(menu.getByRole("menuitem", { name, exact: true })).toBeVisible();
  for (const name of ["Message info", "Edit", "Delete"]) await expect(menu.getByRole("menuitem", { name, exact: true })).toHaveCount(0);
  expect(await cara.page.evaluate(() => getSelection()?.toString() ?? "")).toBe("");
  // The message stays in sight above the menu.
  const [bubble, opened] = [(await theirs.locator("[data-comm-bubble]").boundingBox())!, (await menu.boundingBox())!];
  expect(opened.y).toBeGreaterThanOrEqual(bubble.y + bubble.height);
  await shot(cara.page, "01-phone-long-press");
  await menu.getByRole("menuitem", { name: "👍" }).tap();
  await expect(menu).toHaveCount(0);
  await expect(theirs.locator('[data-reaction="👍"]').or(theirs.getByRole("button", { name: /👍/ })).first()).toBeVisible();
  await expect(row(page, "Launch is on Friday").getByRole("button", { name: /👍/ })).toBeVisible({ timeout: 30_000 });
  // A tap beside it closes it and does nothing else.
  await touch.hold(theirs.getByText("Launch is on Friday"));
  await expect(menu).toBeVisible();
  await cara.page.waitForTimeout(300);
  await cara.page.touchscreen.tap(195, 800);
  await expect(menu).toHaveCount(0);

  // ── A swipe to the right quotes it; up and down, or a short one, doesn't ──
  const replying = cara.page.locator("[data-comm-replying]");
  await touch.drag(theirs.getByText("Launch is on Friday"), 40);
  await touch.drag(theirs.getByText("Launch is on Friday"), 5, 120);
  await expect(replying).toHaveCount(0);
  await expect(menu).toHaveCount(0);
  await touch.drag(theirs.getByText("Launch is on Friday"), 110);
  await expect(replying).toContainText("Launch is on Friday");
  await expect.poll(() => theirs.evaluate((el) => [...el.querySelectorAll<HTMLElement>("div")].every((d) => !d.style.transform))).toBe(true);
  const phoneBox = cara.page.getByRole("textbox", { name: "Message #General" });
  await expect(phoneBox).toBeFocused();
  await shot(cara.page, "02-phone-replying");
  await phoneBox.fill("Friday works");
  await cara.page.getByRole("button", { name: "Send", exact: true }).tap();
  await expect(replying).toHaveCount(0);
  await expect(row(cara.page, "Friday works").locator("[data-comm-quote]")).toContainText("Launch is on Friday");

  // ── It's a message in the chat itself, not in a thread; its quote goes to the original ──
  const answer = row(page, "Friday works");
  await expect(answer).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: /\d+ repl/ })).toHaveCount(0);
  for (let i = 0; i < 25; i++) await db`insert into comm_messages (conversation_id, topic_id, agency_id, sub_account_id, author_user_id, kind, body, created_at)
    select conversation_id, topic_id, agency_id, sub_account_id, author_user_id, 'user', ${`Filler ${i}`}, created_at + ${`${i + 1} milliseconds`}::interval from comm_messages where body = 'Launch is on Friday' and sub_account_id = ${subAccountId}`;
  await page.reload();
  await expect(answer).toBeInViewport();
  await expect(row(page, "Launch is on Friday").first()).not.toBeInViewport();
  await answer.locator("[data-comm-quote]").click();
  await expect(page.locator(`article`, { hasText: "Launch is on Friday" }).first()).toBeInViewport();

  // ── The desktop's buttons beside a message, and Reply ──
  await say("Budget is approved");
  const mine = row(page, "Budget is approved");
  await mine.hover();
  expect(await mine.locator("[data-comm-actions] > button, [data-comm-actions] > * > button").evaluateAll((all) => all.map((b) => b.getAttribute("aria-label")))).toEqual(["Add a reaction", "Reply", "Reply in thread", "Message options"]);
  await shot(page, "03-desktop-hover");
  await mine.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(page.locator("[data-comm-replying]")).toContainText("Budget is approved");
  await expect(box).toBeFocused();
  await box.press("Escape");
  await expect(page.locator("[data-comm-replying]")).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Thread" })).toHaveCount(0);
  await mine.hover();
  await mine.getByRole("button", { name: "Message options" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["Copy text", "Message info", /ticket/i, "Edit", "Delete"]);

  // ── Message info in a group: a third person who hasn't read it ──
  await page.keyboard.press("Escape");
  const quietEmail = `${unique("quiet")}@e2e.test`;
  const ctx = await browser.newContext();
  const quietPage = await ctx.newPage();
  await signUp(quietPage, "Quentin Quiet", quietEmail);
  await db`insert into agency_members (agency_id, user_id, role) select ${agencyId}, id, 'staff' from auth.users where email = ${quietEmail}`;
  await ctx.close();
  await page.reload();
  await say("Final artwork is in");
  await expect(row(cara.page, "Final artwork is in")).toBeVisible({ timeout: 30_000 });
  await row(page, "Final artwork is in").hover();
  await row(page, "Final artwork is in").getByRole("button", { name: "Message options" }).click();
  await page.getByRole("menuitem", { name: "Message info" }).click();
  const info = page.getByRole("dialog", { name: "Message info" });
  await expect(info).toContainText("Read by 1 of 2", { timeout: 30_000 });
  await expect(info.locator("[data-info-read]")).toContainText(/Cara Client.*Today at \d+:\d\d (am|pm)/s);
  await expect(info.locator("[data-info-waiting]")).toContainText("Quentin Quiet");
  await shot(page, "04-message-info");
  await info.getByRole("button", { name: "Close" }).click();
  // One of two read it: not blue.
  await expect(tick("Final artwork is in")).toHaveAttribute("data-tick", "sent");
  await db`insert into comm_presence (user_id, agency_id, last_seen_at) select id, ${agencyId}, now() from auth.users where email = ${quietEmail}`;
  await page.reload();
  await expect(tick("Final artwork is in")).toHaveAttribute("data-tick", "delivered");

  // ── The people list: a dot and Online / Last seen on everyone ──
  await db`update comm_presence set last_seen_at = now() - interval '2 hours' where user_id = (select id from auth.users where email = ${quietEmail})`;
  await page.reload();
  await page.getByRole("button", { name: "3 people" }).click();
  await expect(page.locator("[data-chat-person]")).toHaveCount(3);
  await expect(page.locator("[data-chat-person] [data-presence]")).toHaveCount(3);
  const someone = (name: string) => page.locator("[data-chat-person]", { hasText: name });
  await expect(someone("Cara Client").locator('[data-presence="online"]')).toBeVisible();
  await expect(someone("Cara Client")).toContainText("Online");
  await expect(someone("Quentin Quiet").locator('[data-presence="offline"]')).toBeVisible();
  await expect(someone("Quentin Quiet")).toContainText(/Last seen .+ at \d+:\d\d (am|pm)/);
  await shot(page, "05-people");
  await page.keyboard.press("Escape");

  // ── One to one: Online / Last seen in the header ──
  await cara.page.goto(`${base}?dm=${owner!.user_id}`);
  await expect(cara.page.locator("[data-dm-seen]")).toContainText("Online");
  await shot(cara.page, "06-dm-online");
  await page.goto(`/agency/${agencyId}`);
  await db`update comm_presence set last_seen_at = now() - interval '3 days' where user_id = ${owner!.user_id}`;
  await cara.page.reload();
  await expect(cara.page.locator("[data-dm-seen]")).toContainText(/Last seen [A-Z][a-z]{2} \d+.* at \d+:\d\d (am|pm)/);
  await shot(cara.page, "07-dm-last-seen");
  // Outside the chats nobody goes online.
  await page.waitForTimeout(2_000);
  expect((await db`select 1 from comm_presence where user_id = ${owner!.user_id} and last_seen_at > now() - interval '1 day'`).length).toBe(0);

  expect([...direct].sort()).toEqual(expect.arrayContaining(["comm_read", "comm_seen"]));
  expect(errors).toEqual([]);
  await cara.page.context().close();
});
