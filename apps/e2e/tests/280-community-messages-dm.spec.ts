import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { db, eventually, setPortalTheme } from "./helpers";
import { member, seedMessages } from "./messages-helpers";

// Community Phase 3, Messages (docs/COMMUNITY.md "Messages"), one to one: the team turns member chat on in the new
// Member chat card; two members in two browsers see each other's messages arrive without reloading, the unread count
// in the list and the sidebar, "Seen", mute, pin and archive, a report the team sees (with the shared text only), block,
// the old /chats links, and both layouts (1440: list beside the conversation; 390: each full screen, no wider than the
// phone) in the Warm Beige and Futuristic Dark presets. Screenshots go to test-results/community-messages.
const SHOTS = process.env.PORTAL_SHOTS ?? "test-results/community-messages";

test("messages: two members chat live, with unread counts, Seen, mute, pin, archive, report, block and the old links", async ({ page, browser }) => {
  test.setTimeout(240_000);
  mkdirSync(SHOTS, { recursive: true });
  const { subAccountId, members } = await seedMessages(page, ["Neha Kapoor", "Ravi Sharma"]);
  const [neha, ravi] = members as [(typeof members)[0], (typeof members)[0]];
  const base = `/learn/${subAccountId}`;

  const a = await member(browser, subAccountId, neha.email);
  const b = await member(browser, subAccountId, ravi.email);

  // Empty inbox: a friendly empty state with one action.
  await a.goto(`${base}/messages`);
  await expect(a.locator('[data-empty-state="messages"]')).toContainText("No messages yet");

  // The old link to a member's chat opens a new conversation to them; the first message starts it.
  await a.goto(`${base}/chats/${ravi.id}`);
  await a.waitForURL(/\/messages\/new\?to=/);
  await a.getByRole("textbox", { name: "Message" }).fill("Hi Ravi! Shall we practise speaking on Saturday?");
  await a.getByRole("textbox", { name: "Message" }).press("Enter");
  await a.waitForURL(/\/messages\/[0-9a-f-]{36}$/);
  const threadId = a.url().split("/").pop()!;
  const threadA = a.locator('[data-thread="Ravi S"]');
  await expect(threadA.locator('[data-message="mine"]')).toContainText("Hi Ravi! Shall we practise speaking on Saturday?");
  // A's list shows it beside the conversation (desktop).
  await expect(a.locator('[data-thread-row="Ravi S"]')).toContainText("You: Hi Ravi!");

  // B: the sidebar's Messages count, the row's unread count; opening it reads it, and A sees "Seen" without reloading.
  await b.goto(`${base}/members`);
  await expect(b.locator("[data-chat-unread]").first()).toHaveText("1");
  await b.locator(`a[href="${base}/messages"]`).filter({ visible: true }).first().click();
  await b.waitForURL(/\/messages$/);
  const rowB = b.locator('[data-thread-row="Neha K"]');
  await expect(rowB.getByLabel("1 unread")).toBeVisible();
  await rowB.getByRole("link").click();
  await b.waitForURL(new RegExp(`/messages/${threadId}$`));
  await expect(b.locator('[data-thread="Neha K"] [data-message="theirs"]')).toContainText("Saturday");
  // Opening a conversation keeps the page where it is (the header stays below the top bar).
  expect(await b.evaluate(() => window.scrollY)).toBe(0);
  await expect(threadA.locator("[data-seen]")).toHaveText(/Seen/, { timeout: 20_000 });
  await expect(b.locator("[data-chat-unread]")).toHaveCount(0);

  // B replies; A sees it arrive without reloading, and the conversation is read for A too.
  await b.getByRole("textbox", { name: "Message" }).fill("Yes! 7 pm works for me.");
  await b.getByRole("button", { name: "Send" }).click();
  await expect(b.locator('[data-thread="Neha K"] [data-message="mine"]').last()).toContainText("7 pm");
  await expect(threadA.locator('[data-message="theirs"]').last()).toContainText("Yes! 7 pm works for me.", { timeout: 20_000 });
  await expect(a.locator('[data-thread-row="Ravi S"]')).toContainText("Yes! 7 pm");

  // Reply to a message (quoted) and edit your own.
  await threadA.locator('[data-message="theirs"]').last().hover();
  await threadA.locator('[data-message="theirs"]').last().getByRole("button", { name: "Message options" }).click();
  await a.getByRole("menuitem", { name: "Reply" }).click();
  await expect(a.locator("[data-composer]")).toContainText("Replying to Ravi S");
  await a.getByRole("textbox", { name: "Message" }).fill("Great, see you then");
  await a.getByRole("textbox", { name: "Message" }).press("Enter");
  const last = threadA.locator('[data-message="mine"]').last();
  await expect(last).toContainText("Yes! 7 pm works for me.");
  await expect(last).toContainText("Great, see you then");
  await last.hover();
  await last.getByRole("button", { name: "Message options" }).click();
  await a.getByRole("menuitem", { name: "Edit" }).click();
  await a.getByRole("textbox", { name: "Message" }).fill("Great, see you at 7!");
  await a.getByRole("button", { name: "Save" }).click();
  await expect(last).toContainText("Great, see you at 7!");
  await expect(last).toContainText("edited");
  await expect(b.locator('[data-thread="Neha K"] [data-message="theirs"]').last()).toContainText("Great, see you at 7!", { timeout: 20_000 });

  // Mute, pin and archive (each member's own).
  await a.getByRole("button", { name: "Conversation info" }).click();
  await a.locator("[data-mute]").click();
  await expect(a.getByText("Muted.")).toBeVisible();
  await a.locator("[data-pin]").click();
  await expect(a.getByText("Pinned to the top.")).toBeVisible();
  await a.getByRole("button", { name: "Close info" }).click();
  const rowA = a.locator('[data-thread-row="Ravi S"]');
  await expect(rowA.getByLabel("Muted")).toBeVisible({ timeout: 20_000 });
  await expect(rowA.getByLabel("Pinned")).toBeVisible();
  // A muted conversation isn't counted, and doesn't email.
  const [{ n: mailsBefore }] = await db<[{ n: number }]>`select count(*)::int as n from messages m join conversations c on c.id = m.conversation_id
    join contacts k on k.id = c.contact_id where k.id = ${neha.id} and m.direction = 'outbound' and m.body like '%sent you a message%'`;
  await b.getByRole("textbox", { name: "Message" }).fill("Bring your notebook.");
  await b.getByRole("button", { name: "Send" }).click();
  await a.goto(`${base}/members`);
  await expect(a.locator("[data-chat-unread]")).toHaveCount(0);
  const [{ n: mailsAfter }] = await db<[{ n: number }]>`select count(*)::int as n from messages m join conversations c on c.id = m.conversation_id
    join contacts k on k.id = c.contact_id where k.id = ${neha.id} and m.direction = 'outbound' and m.body like '%sent you a message%'`;
  expect(mailsAfter).toBe(mailsBefore);
  await a.goto(`${base}/messages/${threadId}`);
  await a.getByRole("button", { name: "Conversation info" }).click();
  await a.locator("[data-archive]").click();
  await expect(a.getByText(/Archived\. A new message brings it back\./)).toBeVisible();
  await a.getByRole("button", { name: "Close info" }).click();
  await expect(a.locator('[data-thread-row="Ravi S"]')).toHaveCount(0, { timeout: 20_000 });
  await a.getByRole("button", { name: /^Archived \(1\)/ }).click();
  await expect(a.locator('[data-thread-row="Ravi S"]')).toBeVisible();
  await a.getByRole("button", { name: "← All conversations" }).click();

  // Filters and search in the list.
  await a.goto(`${base}/messages`);
  await a.getByRole("button", { name: "Groups", exact: true }).click();
  await expect(a.getByText("No groups yet.")).toBeVisible();

  // B reports A's message, sharing its text; the team sees the report (never the conversation) and resolves it.
  const theirs = b.locator('[data-thread="Neha K"] [data-message="theirs"]').first();
  await theirs.hover();
  await theirs.getByRole("button", { name: "Message options" }).click();
  await b.getByRole("menuitem", { name: "Report" }).click();
  await b.getByRole("dialog", { name: "Report message" }).getByLabel("Spam").check();
  await b.locator("[data-report-send]").click();
  await expect(b.getByText("Thanks. The team will take a look.")).toBeVisible();
  await page.goto(`/s/${subAccountId}/learning/settings`);
  const reports = page.locator('[data-testid="member-chat-reports"]');
  await expect(reports).toContainText("1 open");
  await expect(reports.locator('[data-report="spam"]')).toContainText("Ravi S reported Neha K (one message).");
  await expect(reports.locator('[data-report="spam"]')).toContainText("Shared message: Hi Ravi! Shall we practise speaking on Saturday?");
  await expect(page.locator('[data-testid="member-chat-stats"]')).toContainText("Conversations");
  await reports.getByRole("button", { name: "Resolve" }).click();
  await expect(page.getByText("Marked resolved.")).toBeVisible();

  // B blocks A: neither can message the other until it's undone.
  await b.getByRole("button", { name: "Conversation info" }).click();
  b.once("dialog", (d) => d.accept());
  await b.locator("[data-block]").click();
  await b.getByRole("button", { name: "Close info" }).click();
  await expect(b.locator('[data-cant-send="blocked_by_me"]')).toBeVisible();
  await a.goto(`${base}/messages/${threadId}`);
  await expect(a.locator('[data-cant-send="blocked_me"]')).toBeVisible();
  await b.locator('[data-cant-send="blocked_by_me"]').getByRole("button", { name: "Unblock" }).click();
  await expect(b.getByRole("textbox", { name: "Message" })).toBeVisible({ timeout: 20_000 });
  // A new message brings the archived conversation back for A.
  await b.getByRole("textbox", { name: "Message" }).fill("See you Saturday!");
  await b.getByRole("button", { name: "Send" }).click();
  await a.goto(`${base}/messages`);
  await expect(a.locator('[data-thread-row="Ravi S"]')).toContainText("See you Saturday!");

  // The old addresses: /chats keeps its query; /chats/<member> opens the conversation.
  await a.goto(`${base}/chats?from=email`);
  await a.waitForURL(/\/messages\?from=email$/);
  await a.goto(`${base}/chats/${ravi.id}`);
  await a.waitForURL(new RegExp(`/messages/${threadId}$`));
  // A conversation that isn't yours isn't shown.
  await a.goto(`${base}/messages/00000000-0000-4000-8000-000000000000`);
  await expect(a.locator("[data-thread-missing]")).toBeVisible();

  // The team can't read the messages anywhere: nothing in the account's conversations, and RLS shows them nothing.
  const [leak] = await db`select count(*)::int as n from messages m join conversations c on c.id = m.conversation_id
    join contacts k on k.id = c.contact_id where k.sub_account_id = ${subAccountId} and (m.body like '%practise speaking%' or m.body like '%7 pm%')`;
  expect(leak).toMatchObject({ n: 0 });

  // Layouts and screenshots in two presets: 1440 (list beside the conversation) and 390 (each full screen).
  for (const preset of ["warm-beige", "futuristic-dark"] as const) {
    await setPortalTheme(subAccountId, preset);
    await a.goto(`${base}/messages/${threadId}`);
    await expect(a.locator("[data-messages-list]")).toBeVisible();
    await expect(a.locator('[data-thread="Ravi S"]')).toBeVisible();
    await a.screenshot({ path: `${SHOTS}/1440-${preset}-thread.png` });
    const phone = await member(browser, subAccountId, ravi.email, { width: 390, height: 844 });
    await phone.goto(`${base}/messages`);
    await expect(phone.locator('[data-thread-row="Neha K"]')).toBeVisible();
    await phone.screenshot({ path: `${SHOTS}/390-${preset}-inbox.png` });
    await phone.locator('[data-thread-row="Neha K"]').getByRole("link").click();
    await phone.waitForURL(/\/messages\/[0-9a-f-]{36}$/);
    await expect(phone.locator("[data-messages-list]")).toBeHidden();
    await expect(phone.locator("[data-thread-back]")).toBeVisible();
    await expect(phone.getByRole("textbox", { name: "Message" })).toBeInViewport();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await phone.screenshot({ path: `${SHOTS}/390-${preset}-thread.png` });
    await phone.locator("[data-thread-back]").click();
    await phone.waitForURL(/\/messages$/);
    await phone.close();
  }
  await setPortalTheme(subAccountId, null);

  // Seen read receipts are kept per member, and A's own last read moved when the reply arrived.
  const reads = await eventually(async () => {
    const r = await db<{ contact_id: string; last_read_at: Date | null }[]>`select contact_id, last_read_at from member_thread_members where thread_id = ${threadId}`;
    return r.every((x) => x.last_read_at) ? r : null;
  }, "both read");
  expect(reads).toHaveLength(2);
});
