import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { db, eventually, longPress, newWorkspace, unique } from "./helpers";

// Chats on a phone (docs/UI.md "Chat boxes", "Chat screens"): Enter is a new line, and the message box stays at the
// bottom of the screen with nothing to scroll to below it, also at the height a keyboard leaves.
const SHOTS = join(process.cwd(), "test-results", "chat-phone");
mkdirSync(SHOTS, { recursive: true });

/** The message box ends at the bottom of the screen, and the page can't be scrolled past it. */
async function pinned(page: Page, send: Locator) {
  await expect.poll(() => send.evaluate((el) => Math.abs(el.closest("[data-chat-composer]")!.getBoundingClientRect().bottom - window.innerHeight))).toBeLessThanOrEqual(1);
  const moved = await page.evaluate(() => {
    window.scrollTo(0, 5_000);
    const main = document.querySelector("main")!;
    main.scrollTop = 5_000;
    return [window.scrollY, main.scrollTop, document.body.scrollTop, document.documentElement.scrollHeight - window.innerHeight];
  });
  expect(moved).toEqual([0, 0, 0, 0]);
  await expect(send).toBeInViewport({ ratio: 1 });
}

test("phone: Enter adds a line and the message box stays at the bottom, in Team Chat, the Client Hub and Conversations", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Pocket");
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  const phone = await ctx.newPage();
  const sizes = async (send: Locator, name: string) => {
    for (const height of [844, 420, 844]) {
      await phone.setViewportSize({ width: 390, height });
      await pinned(phone, send);
      await phone.screenshot({ path: join(SHOTS, `${name}-${height}.png`) });
    }
  };

  for (const [name, url] of [["team-chat", `/s/${subAccountId}/team-chat`], ["client-hub", `/agency/${agencyId}/chat?c=${subAccountId}`]] as const) {
    await phone.goto(url);
    const box = phone.getByRole("textbox", { name: "Message #General" });
    const send = phone.getByRole("button", { name: "Send", exact: true });
    const list = phone.getByTestId("comm-messages");
    await expect(box).toHaveAttribute("enterkeyhint", "enter");
    await box.click();
    await box.pressSequentially(`${name} one`);
    await box.press("Enter");
    await box.pressSequentially("two");
    await expect(box).toHaveValue(`${name} one\ntwo`);
    await expect(list.getByText(`${name} one`)).toHaveCount(0);
    await send.click();
    await expect(list.getByText(`${name} one`)).toBeVisible();
    // Enough to scroll: the list does, the page doesn't, and the newest message stays in view above the keyboard.
    await box.fill(Array.from({ length: 60 }, (_, i) => `${name} line ${i}`).join("\n"));
    await send.click();
    await box.fill(`${name} newest`);
    await send.click();
    await expect(list.getByText(`${name} newest`)).toBeInViewport();
    await sizes(send, name);
    await expect(list.getByText(`${name} newest`)).toBeInViewport();
  }

  // The thread panel fills the phone's screen the same way.
  const list = phone.getByTestId("comm-messages");
  await longPress(list.locator("article", { hasText: "client-hub newest" }).getByText("client-hub newest"));
  await phone.getByRole("menuitem", { name: "Reply in thread" }).tap();
  const thread = phone.getByRole("complementary", { name: "Thread" });
  await expect(thread.getByRole("textbox", { name: "Reply…" })).toBeVisible();
  await sizes(thread.getByRole("button", { name: "Send", exact: true }), "thread");

  // Conversations: an open thread.
  const email = `${unique("asha")}@gmail.com`;
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Asha");
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByRole("button", { name: "Add contact" }).click();
  const contact = await eventually(async () => (await db`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");
  await phone.setViewportSize({ width: 390, height: 844 });
  await phone.goto(`/s/${subAccountId}/contacts/${contact.id}`);
  await phone.getByRole("button", { name: "Message" }).first().click();
  await phone.waitForURL(/conversations\?c=/);
  await phone.getByLabel("Send as").selectOption("note");
  const note = phone.getByRole("textbox", { name: "Message", exact: true });
  const send = phone.getByRole("button", { name: "Send", exact: true });
  await note.fill(Array.from({ length: 60 }, (_, i) => `note line ${i}`).join("\n"));
  await note.press("Enter");
  await expect(note).toHaveValue(/note line 59\n$/);
  await send.click();
  await expect(phone.getByText("note line 59")).toBeInViewport();
  await sizes(send, "conversations");
  await expect(phone.getByText("note line 59")).toBeInViewport();
  // Back in the list, the page scrolls as usual.
  await phone.getByRole("link", { name: "Back to conversations" }).click();
  await expect(phone.getByRole("heading", { name: "Conversations" })).toBeVisible();
  expect(await phone.evaluate(() => getComputedStyle(document.body).position)).toBe("static");
  await ctx.close();
});
