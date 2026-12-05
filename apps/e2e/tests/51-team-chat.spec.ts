import { expect, test, type Page } from "@playwright/test";
import { newWorkspace, signUp, unique } from "./helpers";

test("team chat: a message to a colleague with an unread count; quick notes keep what was typed when you switch away; delete asks first", async ({ page, browser }) => {
  const { agencyId } = await newWorkspace(page, "Huddle");
  const email = `${unique("kiran")}@e2e.test`;
  await page.goto(`/agency/${agencyId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext();
  const kiran = await ctx.newPage();
  await signUp(kiran, "Kiran Rao", email);
  await kiran.goto(new URL((await linkIn())!).pathname);
  await kiran.getByRole("button", { name: "Accept invitation" }).click();
  await kiran.waitForURL((u) => !u.pathname.startsWith("/invite"));

  const clients = (p: Page) => p.getByRole("navigation", { name: "Client accounts" });
  const thread = (p: Page) => clients(p).getByRole("link", { name: /Huddle Clinic/ });

  // The owner writes in the clinic's chat (Ctrl+Enter sends).
  await page.goto(`/agency/${agencyId}/chat`);
  await expect(thread(page)).toContainText("No messages yet");
  await thread(page).click();
  await expect(page.getByRole("heading", { name: "Huddle Clinic" })).toBeVisible();
  await expect(page.getByText("No messages yet. Start the conversation.")).toBeVisible();
  await page.getByLabel("Message").fill("Sent the client their login. Ask before changing the funnel.");
  await page.getByLabel("Message").press("Control+Enter");
  await expect(page.getByText("Sent the client their login.")).toBeVisible();
  await expect(page.getByText(/^You · /)).toBeVisible();
  await expect(page.getByLabel("Message")).toHaveValue("");

  // Kiran has one unread; opening the chat clears it.
  await kiran.goto(`/agency/${agencyId}/chat`);
  await expect(thread(kiran).locator("span.rounded-full")).toHaveText("1");
  await expect(thread(kiran)).toContainText("Sent the client their login.");
  await thread(kiran).click();
  await expect(kiran.getByText(/^Huddle Owner · /)).toBeVisible();
  await expect(thread(kiran).locator("span.rounded-full")).toHaveCount(0);
  await kiran.reload();
  await expect(thread(kiran).locator("span.rounded-full")).toHaveCount(0);
  await kiran.getByLabel("Message").fill("Got it, I'll check with you first.");
  await kiran.getByRole("button", { name: "Send" }).click();
  await expect(kiran.getByLabel("Message")).toHaveValue("");
  await expect(kiran.getByText(/^You · /)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/^Kiran Rao · /)).toBeVisible();

  // Quick notes: two notes. Typing into the second and switching straight back to the first keeps it.
  await page.getByRole("link", { name: "Quick notes" }).click();
  await expect(page.getByText("No notes yet. Add one for logins, preferences or links.")).toBeVisible();
  await page.getByRole("button", { name: "New note" }).click();
  await page.getByLabel("Note title").fill("Logins");
  await page.getByLabel("Note", { exact: true }).fill("WordPress: admin / see 1Password");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "New note" }).click();
  await expect(page.getByLabel("Note title")).toHaveValue("Untitled note");
  await page.getByLabel("Note title").fill("Preferences");
  await page.getByLabel("Note", { exact: true }).fill("Prefers WhatsApp over email.");
  await page.getByRole("button", { name: /^Logins/ }).click();
  await expect(page.getByLabel("Note title")).toHaveValue("Logins");
  await expect(page.getByRole("button", { name: /^Preferences/ })).toBeVisible();
  await page.getByRole("button", { name: /^Preferences/ }).click();
  await expect(page.getByLabel("Note", { exact: true })).toHaveValue("Prefers WhatsApp over email.");

  // Leaving for the Chat tab right after typing still saves it.
  await page.getByLabel("Note", { exact: true }).fill("Prefers WhatsApp over email. Never call before 11.");
  await page.getByRole("link", { name: "Chat", exact: true }).click();
  await expect(page.getByLabel("Message")).toBeVisible();

  // Kiran sees both notes, as typed.
  await kiran.goto(`/agency/${agencyId}/chat`);
  await thread(kiran).click();
  await kiran.getByRole("link", { name: "Quick notes" }).click();
  await kiran.getByRole("button", { name: /^Preferences/ }).click();
  await expect(kiran.getByLabel("Note", { exact: true })).toHaveValue("Prefers WhatsApp over email. Never call before 11.");
  await expect(kiran.getByRole("button", { name: /^Logins/ })).toBeVisible();

  // Deleting asks first.
  await page.getByRole("link", { name: "Quick notes" }).click();
  await page.getByRole("button", { name: /^Logins/ }).click();
  await expect(page.getByLabel("Note title")).toHaveValue("Logins");
  page.once("dialog", (d) => {
    expect(d.message()).toContain("Delete the note “Logins”?");
    void d.dismiss();
  });
  await page.getByRole("button", { name: "Delete note" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: /^Logins/ })).toBeVisible();
  await page.getByRole("button", { name: /^Logins/ }).click();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Delete note" }).click();
  await expect(page.getByRole("button", { name: /^Logins/ })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: /^Logins/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Preferences/ })).toBeVisible();
  await ctx.close();
});
