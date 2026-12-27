import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, signUp, unique, uniquePhone } from "./helpers";

test("Client Hub team side: an Internal Team message with an unread count; team notes keep what was typed when you switch away; delete asks first", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Huddle");
  const email = `${unique("kiran")}@e2e.test`;
  await page.goto(`/agency/${agencyId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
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

  // Team notes about a client: beside its tasks, also from its chat's ⋯ menu (agency-only).
  const clientRow = (p: Page) => p.getByRole("region", { name: "Client accounts" }).getByRole("link", { name: /Huddle Clinic/ });
  await page.getByRole("tab", { name: /^Clients/ }).click();
  await clientRow(page).click();
  await expect(page.getByRole("heading", { name: "Huddle Clinic" })).toBeVisible();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Team notes" }).click();
  await page.waitForURL(/tab=projects/);
  const notes = (p: Page) => p.locator("[data-team-notes]");
  const tab = (p: Page, name: string) => notes(p).getByRole("tab", { name, exact: true });
  const title = (p: Page) => notes(p).getByLabel("Note title");
  const text = (p: Page) => notes(p).getByLabel("Note", { exact: true });
  const saved = (p: Page) => notes(p).locator('[data-note-status="saved"]');
  await expect(notes(page).getByText("Only your agency's team sees these.")).toBeVisible();

  // Two notes, typed straight into the page: no Edit or Save. Switching right after typing keeps it.
  await notes(page).getByRole("button", { name: "New note" }).click();
  await title(page).fill("Logins");
  await title(page).press("Enter");
  await page.keyboard.type("WordPress: admin / a**b**c*1");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- Site: https://site.example.com/login now");
  await expect(saved(page)).toBeVisible();
  await expect(notes(page).getByText("just now")).toBeVisible();
  await expect(notes(page).getByRole("button", { name: /^(Save|Edit)$/ })).toHaveCount(0);
  await notes(page).getByRole("button", { name: "New note" }).click();
  await expect(title(page)).toHaveValue("");
  await title(page).fill("Preferences");
  await text(page).click();
  await page.keyboard.type("Prefers WhatsApp over email.");
  await tab(page, "Logins").click();
  await expect(title(page)).toHaveValue("Logins");
  // The password is as typed, and the line is a list item with its address as a link.
  await expect(text(page).locator("p").first()).toHaveText("WordPress: admin / a**b**c*1");
  const link = text(page).getByRole("listitem").getByRole("link", { name: "https://site.example.com/login" });
  await expect(link).toHaveAttribute("target", "_blank");
  expect((await db`select content from team_notes where sub_account_id = ${subAccountId} and title = 'Logins'`)[0]!.content).toBe("WordPress: admin / a**b**c*1\n- Site: https://site.example.com/login now");

  // A click on it opens a new tab; the small box under it changes or removes it.
  await page.context().route("https://site.example.com/**", (r) => r.fulfill({ body: "ok" }));
  const [popup] = await Promise.all([page.waitForEvent("popup"), link.click()]);
  expect(popup.url()).toBe("https://site.example.com/login");
  await popup.close();
  await link.hover();
  await notes(page).getByRole("button", { name: "Edit link" }).click();
  const form = notes(page).getByRole("form", { name: "Link" });
  await form.getByLabel("Text").fill("the login page");
  await form.getByLabel("Link").fill("javascript:alert(1)");
  await form.getByRole("button", { name: "Apply" }).click();
  await expect(form.getByRole("alert")).toHaveText("That isn't a web address.");
  await form.getByLabel("Link").fill("site.example.com/wp-admin");
  await form.getByRole("button", { name: "Apply" }).click();
  const renamed = text(page).getByRole("link", { name: "the login page" });
  await expect(renamed).toHaveAttribute("href", "https://site.example.com/wp-admin");
  const savedText = async () => (await db`select content from team_notes where sub_account_id = ${subAccountId} and title = 'Logins'`)[0]!.content;
  await expect.poll(savedText).toBe("WordPress: admin / a**b**c*1\n- Site: [the login page](https://site.example.com/wp-admin) now");
  await renamed.hover();
  await notes(page).getByRole("button", { name: "Remove link" }).click();
  await expect(text(page).getByRole("link")).toHaveCount(0);
  await expect.poll(savedText).toBe("WordPress: admin / a**b**c*1\n- Site: the login page now");

  // A bare address: removed, it stays plain while typing on and after a reload; a new one still links.
  await text(page).press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Old: https://old.example.com ");
  await text(page).getByRole("link", { name: "https://old.example.com" }).hover();
  await notes(page).getByRole("button", { name: "Remove link" }).click();
  await expect(text(page).getByRole("link")).toHaveCount(0);
  await page.keyboard.type(" "); // right after it: not a link again
  await page.keyboard.press("Control+End");
  await page.keyboard.type("new: https://new.example.com");
  await expect.poll(savedText).toContain("Old: [https://old.example.com]()  new: https://new.example.com");
  await expect(saved(page)).toBeVisible();
  await page.reload();
  await tab(page, "Logins").click();
  await expect(text(page)).toContainText("Old: https://old.example.com");
  await expect(text(page).getByRole("link")).toHaveText(["https://new.example.com"]);
  // Pasted over, it's a new address: a link.
  await text(page).locator("[data-plain-address]").click({ clickCount: 1 });
  await text(page).locator("[data-plain-address]").evaluate((el) => window.getSelection()!.selectAllChildren(el));
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData("text/plain", "https://again.example.com");
    document.activeElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(text(page).locator('a[href="https://again.example.com"]')).toBeVisible();

  // A long note scrolls inside the card, which keeps its size.
  const height = (await notes(page).boundingBox())!.height;
  await db`update team_notes set content = ${Array.from({ length: 120 }, (_, i) => `Line ${i + 1}`).join("\n")} where sub_account_id = ${subAccountId} and title = 'Preferences'`;
  await page.reload();
  await tab(page, "Preferences").click();
  await expect(text(page).getByText("Line 120", { exact: true })).toBeAttached();
  expect((await notes(page).boundingBox())!.height).toBe(height);
  expect(await notes(page).locator("[data-note-scroll]").evaluate((el) => el.scrollHeight > el.clientHeight + 100)).toBe(true);

  // Leaving for the chat right after typing still saves it.
  await text(page).click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("Prefers WhatsApp over email. Never call before 11.");
  await page.getByRole("navigation", { name: "Client" }).getByRole("link", { name: "Chat" }).click();
  await expect(page.getByRole("textbox", { name: "Message #General" })).toBeVisible();

  // Kiran sees both notes, as typed, from the notes' old address too.
  // (The save on leaving runs as the chat opens, so Kiran may need a reload to see it.)
  await expect(async () => {
    await kiran.goto(`/agency/${agencyId}/chat?notes=${subAccountId}`);
    await kiran.waitForURL(/tab=projects/);
    await tab(kiran, "Preferences").click();
    await expect(text(kiran)).toHaveText("Prefers WhatsApp over email. Never call before 11.", { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expect(tab(kiran, "Logins")).toBeVisible();

  // Both type in the same note: the second to save is asked, and neither text is lost.
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}&tab=notes`);
  await tab(page, "Preferences").click();
  await text(kiran).press("Control+End");
  await kiran.keyboard.type(" Kiran was here.");
  await expect.poll(async () => (await db`select content from team_notes where sub_account_id = ${subAccountId} and title = 'Preferences'`)[0]!.content).toContain("Kiran was here.");
  await text(page).press("Control+End");
  await page.keyboard.type(" Mine.");
  await expect(notes(page).getByRole("alert")).toContainText("Kiran Rao changed this note while you were typing.");
  await notes(page).getByRole("button", { name: "Use theirs" }).click();
  await expect(text(page)).toHaveText("Prefers WhatsApp over email. Never call before 11. Kiran was here.");
  await expect(saved(page)).toBeVisible();

  // Deleting asks first.
  const remove = async () => {
    await notes(page).getByRole("button", { name: "Note options" }).click();
    await page.getByRole("menuitem", { name: "Delete note" }).click();
  };
  await tab(page, "Logins").click();
  page.once("dialog", (d) => {
    expect(d.message()).toContain("Delete the note “Logins”?");
    void d.dismiss();
  });
  await remove();
  await page.reload();
  await tab(page, "Logins").click();
  page.once("dialog", (d) => void d.accept());
  await remove();
  await expect(tab(page, "Logins")).toHaveCount(0);
  await page.reload();
  await expect(tab(page, "Preferences")).toBeVisible();
  await expect(tab(page, "Logins")).toHaveCount(0);

  // The earlier team chat is one click away, and leads back.
  await notes(page).getByRole("link", { name: /Earlier team chat/ }).click();
  await expect(page.getByRole("heading", { name: "Earlier team chat" })).toBeVisible();
  await page.getByRole("link", { name: "Back to Team notes" }).click();
  await expect(tab(page, "Preferences")).toBeVisible();
  await ctx.close();
});
