import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/REPORTING.md "Emails".
test("reporting: email report by source, email and day, with CSV", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Mailer");
  const [wf] = await db`insert into workflows (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'Welcome series') returning id`;
  const [contact] = await db`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Asha', 'asha@example.com') returning id`;
  const [c] = await db`insert into conversations (agency_id, sub_account_id, contact_id) values (${agencyId}, ${subAccountId}, ${contact!.id}) returning id`;
  // All three on one India day (yesterday noon onwards), so "Day" shows one row whatever time the test runs.
  const [day] = await db`select ((date_trunc('day', now() at time zone 'Asia/Kolkata') - interval '1 day' + interval '12 hours') at time zone 'Asia/Kolkata') as base`;
  const base = day!.base;
  await db`insert into messages (agency_id, sub_account_id, conversation_id, channel, direction, subject, body, status, error, opened_at, clicked_at, workflow_id, created_at) values
    (${agencyId}, ${subAccountId}, ${c!.id}, 'email', 'outbound', 'Welcome!', 'x', 'delivered', null, ${base}::timestamptz + interval '10 minutes', ${base}::timestamptz + interval '10 minutes', ${wf!.id}, ${base}::timestamptz),
    (${agencyId}, ${subAccountId}, ${c!.id}, 'email', 'outbound', 'Day 2', 'x', 'delivered', null, null, null, ${wf!.id}, ${base}::timestamptz + interval '30 minutes'),
    (${agencyId}, ${subAccountId}, ${c!.id}, 'email', 'outbound', 'Day 3', 'x', 'failed', 'Bounced: mailbox full', null, null, ${wf!.id}, ${base}::timestamptz + interval '50 minutes')`;

  await page.goto(`/s/${subAccountId}/reporting`);
  await page.getByRole("navigation", { name: "Reports" }).getByRole("link", { name: "Emails report" }).click();
  await page.waitForURL(/reporting\/emails/);
  const totals = page.locator("[data-email-totals]");
  await expect(totals).toContainText("Emails sent3");
  await expect(totals).toContainText("Open rate50.0%");
  await expect(totals).toContainText("Bounced1");
  await expect(page.locator('[data-row="Automations"]')).toContainText("3");

  await page.getByRole("link", { name: "Email", exact: true }).click();
  await expect(page.locator('[data-row="Welcome!"]')).toContainText("Automation: Welcome series");
  await page.getByRole("link", { name: "Day", exact: true }).click();
  await expect(page.locator("[data-email-report] tbody tr")).toHaveCount(1);

  const res = await page.request.get(`/s/${subAccountId}/reporting/emails/export?days=30&by=email`);
  expect(res.headers()["content-type"]).toContain("text/csv");
  expect(await res.text()).toContain('"Welcome!","Automation: Welcome series","1","1","1","100","1","100","0","0","0"');
});
