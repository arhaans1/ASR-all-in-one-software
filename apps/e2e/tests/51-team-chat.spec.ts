import { expect, test, type Page } from "@playwright/test";
import { newWorkspace, signUp, unique } from "./helpers";

test("Client Hub team side: an Internal Team message with an unread count; team notes keep what was typed when you switch away; delete asks first", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Huddle");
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

  // The agency's Internal Team chat (docs/COMM-HUB.md): the owner writes (Ctrl+Enter sends).
  const team = (p: Page) => p.getByRole("region", { name: "Team" }).getByRole("link", { name: /Internal Team/ });
  await page.goto(`/agency/${agencyId}/chat`);
  await expect(page.getByRole("heading", { name: "Client Hub" })).toBeVisible();
  // The rail's Team tab: Internal Team, Groups, then everyone on the team (docs/COMM-HUB.md "Rail, unread and search").
  await page.getByRole("tab", { name: /^Team/ }).click();
  await team(page).click();
  await expect(page.getByRole("heading", { name: "Internal Team" })).toBeVisible();
  await expect(page.getByText("This is the start of #General.")).toBeVisible();
  const box = (p: Page) => p.getByRole("textbox", { name: "Message #General" });
  await box(page).fill("Sent the client their login. Ask before changing the funnel.");
  await box(page).press("Control+Enter");
  await expect(page.getByTestId("comm-messages").getByText("Sent the client their login.")).toBeVisible();
  // Your own message: in your own bubble, without your name (docs/COMM-HUB.md "How messages look"). Others see the name.
  const own = (p: Page, text: string) => p.getByTestId("comm-messages").locator('[data-comm-bubble="own"]', { hasText: text });
  await expect(own(page, "Sent the client their login.")).toBeVisible();
  await expect(page.getByTestId("comm-messages").getByText("Huddle Owner")).toHaveCount(0);
  await expect(box(page)).toHaveValue("");

  // Kiran has one unread; opening the chat clears it.
  await kiran.goto(`/agency/${agencyId}/chat`);
  await expect(kiran.getByRole("tab", { name: /^Team/ }).getByLabel("1 unread")).toBeVisible();
  await kiran.getByRole("tab", { name: /^Team/ }).click();
  await expect(team(kiran).getByLabel("1 unread")).toBeVisible();
  await expect(team(kiran)).toContainText("Sent the client their login.");
  await team(kiran).click();
  await expect(kiran.getByTestId("comm-messages").getByText("Huddle Owner")).toBeVisible();
  await expect(team(kiran).getByLabel(/unread/)).toHaveCount(0);
  await kiran.reload();
  await expect(team(kiran).getByLabel(/unread/)).toHaveCount(0);
  await box(kiran).fill("Got it, I'll check with you first.");
  await kiran.getByRole("button", { name: "Send" }).click();
  await expect(box(kiran)).toHaveValue("");
  await expect(own(kiran, "Got it, I'll check with you first.")).toBeVisible();
  await expect(kiran.getByTestId("comm-messages").getByText("Kiran Rao")).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("comm-messages").getByText("Kiran Rao")).toBeVisible();

  // Team notes about a client: from its chat's ⋯ menu (agency-only).
  const clientRow = (p: Page) => p.getByRole("region", { name: "Client accounts" }).getByRole("link", { name: /Huddle Clinic/ });
  await page.getByRole("tab", { name: /^My clients/ }).click();
  await clientRow(page).click();
  await expect(page.getByRole("heading", { name: "Huddle Clinic" })).toBeVisible();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Team notes" }).click();
  await expect(page.getByRole("heading", { name: "Huddle Clinic · Team notes" })).toBeVisible();

  // Two notes. Typing into the second and switching straight back to the first keeps it.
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

  // Leaving for the chat right after typing still saves it.
  await page.getByLabel("Note", { exact: true }).fill("Prefers WhatsApp over email. Never call before 11.");
  await page.getByRole("link", { name: "Back to chat" }).click();
  await expect(page.getByRole("textbox", { name: "Message #General" })).toBeVisible();

  // Kiran sees both notes, as typed.
  // (The save on leaving runs as the chat opens, so Kiran may need a reload to see it.)
  await expect(async () => {
    await kiran.goto(`/agency/${agencyId}/chat?notes=${subAccountId}`);
    await kiran.getByRole("button", { name: /^Preferences/ }).click();
    await expect(kiran.getByLabel("Note", { exact: true })).toHaveValue("Prefers WhatsApp over email. Never call before 11.", { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expect(kiran.getByRole("button", { name: /^Logins/ })).toBeVisible();

  // Deleting asks first (the old ?c=…&tab=notes address still opens the notes).
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}&tab=notes`);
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
