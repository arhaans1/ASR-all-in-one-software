import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Support tickets (docs/SUPPORT.md): a client account raises a ticket from Help, support staff answer it from the
// super admin panel's Support inbox (with a staff-only note), the customer reads the answer, replies and solves it.
test("Support tickets: raise from Help, answer from the support inbox, reply and solve", async ({ page }) => {
  const { email, agencyId, subAccountId } = await newWorkspace(page, "Ticketing");
  const [me] = await db`select id from profiles where email = lower(${email})`;
  const subject = `Import stops ${Date.now()}`;

  // Help → Contact support.
  await page.goto(`/s/${subAccountId}/help`);
  await page.getByRole("link", { name: "Contact support" }).click();
  await page.getByLabel("Subject").fill(subject);
  await page.getByLabel("Describe the problem").fill("The contacts import stops at row 200.");
  await page.getByRole("button", { name: "Send to support" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/help/tickets/[0-9a-f-]{36}$`));
  await expect(page.getByRole("heading", { name: subject })).toBeVisible();
  await expect(page.getByText("Waiting on support")).toBeVisible();
  const [ticket] = await db`select id, number from support_threads where subject = ${subject}`;
  expect(ticket).toBeTruthy();

  // Support staff: the inbox, a note, then a reply that waits on the customer.
  await db`insert into platform_admins (user_id, role) values (${me!.id}, 'support') on conflict (user_id) do update set role = 'support'`;
  try {
    await page.goto("/admin/support");
    await expect(page.getByRole("heading", { name: "Support inbox" })).toBeVisible();
    await page.getByRole("link", { name: subject }).click();
    await page.waitForURL(`**/admin/support/${ticket!.id}`);
    await page.getByLabel("Reply").fill("Looks like a bad row in the file.");
    await page.getByLabel("Note for staff only (not sent)").check();
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Note: staff only")).toBeVisible();
    await page.getByLabel("Reply").fill("Row 201 has a broken email. Fix it and import again.");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Row 201 has a broken email. Fix it and import again.")).toBeVisible();
    await expect.poll(async () => (await db`select status, assigned_to from support_threads where id = ${ticket!.id}`)[0]).toEqual({ status: "pending", assigned_to: me!.id });
  } finally {
    await db`delete from platform_admins where user_id = ${me!.id}`;
  }

  // Both the copy of the new ticket and the staff reply wait for the email job; the note never does.
  const queued = await db`select author_kind, internal, emailed_at from support_messages where thread_id = ${ticket!.id} order by created_at`;
  expect(queued.map((m) => [m.author_kind, m.internal, m.emailed_at === null])).toEqual([
    ["customer", false, true],
    ["staff", true, false],
    ["staff", false, true],
  ]);

  // The customer sees the answer (not the note), replies and marks it solved.
  await page.goto(`/s/${subAccountId}/help/tickets`);
  await expect(page.getByText("Support replied")).toBeVisible();
  await page.getByRole("link", { name: subject }).click();
  await expect(page.getByText("Row 201 has a broken email. Fix it and import again.")).toBeVisible();
  await expect(page.getByText("Looks like a bad row in the file.")).toHaveCount(0);
  await page.getByLabel("Reply").fill("That fixed it, thanks.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByText("That fixed it, thanks.")).toBeVisible();
  await page.getByRole("button", { name: "Mark as solved" }).click();
  await expect(page.getByText("Solved", { exact: true })).toBeVisible();

  // The agency sees its client accounts' tickets, and can stop client accounts contacting ASR support.
  await page.goto(`/agency/${agencyId}/help/tickets`);
  await expect(page.getByRole("link", { name: subject })).toBeVisible();
  await page.getByLabel("Client accounts can contact").selectOption("off");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await db`select client_support from agency_support_settings where agency_id = ${agencyId}`)[0]?.client_support).toBe("off");

  // The email link opens the ticket in the right place.
  await page.goto(`/support/${ticket!.id}`);
  await page.waitForURL(new RegExp(`/help/tickets/${ticket!.id}$`));
});
