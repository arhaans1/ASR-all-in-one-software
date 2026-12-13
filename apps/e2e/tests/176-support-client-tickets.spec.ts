import { expect, test } from "@playwright/test";
import { db, newWorkspace, signUp, unique } from "./helpers";

// Client tickets (docs/SUPPORT.md "Who answers what"): a client account's own person raises a ticket from Help; it goes
// to the agency (Agency › Client tickets and its support email), never to ASR. The agency answers in the app; the client
// reads the answer in their ticket. Without the agency's client chat, the client has no help chat.
test("Client tickets: a client's ticket goes to its agency, which answers it; ASR never sees it", async ({ page, browser }) => {
  const { email, agencyId, subAccountId } = await newWorkspace(page, "ClientDesk");
  const [me] = await db`select id from profiles where email = lower(${email})`;
  const subject = `Calendar sync ${Date.now()}`;

  // The agency sets the email its client tickets go to.
  await page.goto(`/agency/${agencyId}/help/clients`);
  await expect(page.getByRole("heading", { name: "Client tickets" })).toBeVisible();
  await page.getByLabel("Support email").fill("help@clientdesk-agency.e2e.test");
  await page.getByRole("button", { name: "Save" }).click();
  await expect
    .poll(async () => (await db`select support_email, client_chat from agency_support_settings where agency_id = ${agencyId}`)[0])
    .toEqual({ support_email: "help@clientdesk-agency.e2e.test", client_chat: false });

  // The agency picks which client accounts get the client chat: all are ticked; unticking one leaves it out.
  // While the chat itself is off the list is greyed out (no pointer clicks), but it is still saved, so tick it in code.
  const chatBox = page.locator(`[data-chat-clients] input[value="${subAccountId}"]`);
  await expect(chatBox).toBeChecked();
  await expect(page.locator("[data-chat-clients]")).toHaveCSS("pointer-events", "none");
  await chatBox.evaluate((el) => (el as HTMLInputElement).click());
  await expect(chatBox).not.toBeChecked();
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select count(*)::int as n from support_client_chat_off where sub_account_id = ${subAccountId}`)[0]!.n).toBe(1);
  await page.reload();
  await expect(chatBox).not.toBeChecked();
  await chatBox.evaluate((el) => (el as HTMLInputElement).click());
  await expect(chatBox).toBeChecked();
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select count(*)::int as n from support_client_chat_off where sub_account_id = ${subAccountId}`)[0]!.n).toBe(0);

  // A person from the client's business joins the client account (only that account, not the agency).
  const clientEmail = `${unique("client")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email").fill(clientEmail);
  await dialog.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await dialog.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext();
  try {
    const them = await ctx.newPage();
    await signUp(them, "Client Person", clientEmail);
    await them.goto(new URL((await linkIn())!).pathname);
    await them.getByRole("button", { name: "Accept invitation" }).click();
    await them.waitForURL(new RegExp(`/s/${subAccountId}`));

    // No help chat for clients unless the agency turns it on; tickets work.
    await them.goto(`/s/${subAccountId}/help`);
    await expect(them.getByRole("button", { name: "Ask for help" })).toHaveCount(0);
    await them.getByRole("link", { name: "Contact support" }).click();
    await them.getByLabel("Subject").fill(subject);
    await them.getByLabel("Describe the problem").fill("My Google calendar stopped syncing.");
    await them.getByRole("button", { name: "Send to support" }).click();
    await them.waitForURL(new RegExp(`/s/${subAccountId}/help/tickets/[0-9a-f-]{36}$`));
    const [ticket] = await db`select id, desk from support_threads where subject = ${subject}`;
    expect(ticket).toMatchObject({ desk: "agency" });
    // Queued for the agency's email, never for ASR's staff.
    expect((await db`select agency_emailed_at from support_messages where thread_id = ${ticket!.id}`)[0]!.agency_emailed_at).toBeNull();
    expect((await db`select count(*)::int as n from support_notifications where thread_id = ${ticket!.id}`)[0]!.n).toBe(0);

    // ASR's support inbox doesn't list it.
    await db`insert into platform_admins (user_id, role) values (${me!.id}, 'support') on conflict (user_id) do update set role = 'support'`;
    try {
      await page.goto("/admin/support?status=all");
      await expect(page.getByRole("heading", { name: "Support inbox" })).toBeVisible();
      await expect(page.getByRole("link", { name: subject })).toHaveCount(0);
    } finally {
      await db`delete from platform_admins where user_id = ${me!.id}`;
    }

    // The agency answers from Client tickets.
    await page.goto(`/agency/${agencyId}/help/clients`);
    await page.getByRole("link", { name: subject }).click();
    await page.waitForURL(`**/agency/${agencyId}/help/clients/${ticket!.id}`);
    await page.getByLabel("Reply").fill("Reconnect Google in Calendars › Connections.");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Reconnect Google in Calendars › Connections.")).toBeVisible();
    await expect.poll(async () => (await db`select status, assigned_to from support_threads where id = ${ticket!.id}`)[0]).toEqual({ status: "pending", assigned_to: me!.id });

    // The client reads it in their ticket.
    await them.goto(`/s/${subAccountId}/help/tickets/${ticket!.id}`);
    await expect(them.getByText("Reconnect Google in Calendars › Connections.")).toBeVisible();
  } finally {
    await ctx.close();
  }
});

// Super admin › Support › Help chat AI: support staff see which key ASR's chat uses; only an owner or admin changes it.
// (No key is saved here: other tests' chats would then call a real AI provider.)
test("Help chat AI: staff see it, only an admin can change it", async ({ page }) => {
  const { email } = await newWorkspace(page, "ChatKey");
  const [me] = await db`select id from profiles where email = lower(${email})`;
  try {
    await db`insert into platform_admins (user_id, role) values (${me!.id}, 'support') on conflict (user_id) do update set role = 'support'`;
    await page.goto("/admin/support");
    await page.getByRole("main").getByRole("link", { name: "Help chat AI" }).click();
    await expect(page.getByRole("heading", { name: "Help chat AI" })).toBeVisible();
    await expect(page.getByText("Only the platform owner or an admin can change this.")).toBeVisible();
    await expect(page.locator('input[name="api_key"]')).toHaveCount(0);

    await db`update platform_admins set role = 'admin' where user_id = ${me!.id}`;
    await page.reload();
    await expect(page.getByLabel("Provider", { exact: true })).toBeVisible();
    await expect(page.locator('input[name="api_key"]')).toHaveAttribute("type", "password");
  } finally {
    await db`delete from platform_admins where user_id = ${me!.id}`;
  }
});
