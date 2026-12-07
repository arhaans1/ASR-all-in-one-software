import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/REPORTING.md "Team": what each team member did, with a CSV.
test("reporting: team report shows each member's replies, appointments, deals and tasks", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "TeamRep");
  const [me] = await db`select m.user_id as id from memberships m where m.agency_id = ${agencyId} and m.status = 'active' limit 1`;
  const [contact] = await db`insert into contacts (agency_id, sub_account_id, first_name) values (${agencyId}, ${subAccountId}, 'Asha') returning id`;
  const [c] = await db`insert into conversations (agency_id, sub_account_id, contact_id) values (${agencyId}, ${subAccountId}, ${contact!.id}) returning id`;
  await db`insert into messages (agency_id, sub_account_id, conversation_id, channel, direction, body, status, sent_by, created_at) values
    (${agencyId}, ${subAccountId}, ${c!.id}, 'email', 'inbound', 'Hi', 'delivered', null, now() - interval '20 minutes'),
    (${agencyId}, ${subAccountId}, ${c!.id}, 'email', 'outbound', 'Hello!', 'delivered', ${me!.id}, now() - interval '15 minutes')`;
  const [pipeline] = await db`insert into pipelines (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'Leads') returning id`;
  const [stage] = await db`insert into pipeline_stages (agency_id, sub_account_id, pipeline_id, name, position) values (${agencyId}, ${subAccountId}, ${pipeline!.id}, 'New', 0) returning id`;
  await db`insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value, status, owner_user_id) values
    (${agencyId}, ${subAccountId}, ${pipeline!.id}, ${stage!.id}, ${contact!.id}, 'Implant', 25000, 'won', ${me!.id})`;
  await db`insert into contact_tasks (agency_id, sub_account_id, contact_id, title, assigned_user_id, due_at) values
    (${agencyId}, ${subAccountId}, ${contact!.id}, 'Send quote', ${me!.id}, now() - interval '2 days')`;

  await page.goto(`/s/${subAccountId}/reporting`);
  await page.getByRole("navigation", { name: "Reports" }).getByRole("link", { name: "Team report" }).click();
  await page.waitForURL(/reporting\/team/);
  const row = page.locator('[data-team-row="TeamRep Owner"]');
  await expect(row).toBeVisible();
  // Messages sent, first replies, median first reply (5 min), deals won, won value, overdue tasks.
  await expect(row.locator("td").nth(1)).toHaveText("1");
  await expect(row.locator("td").nth(2)).toHaveText("1");
  await expect(row.locator("td").nth(3)).toHaveText("5 min");
  await expect(row).toContainText("₹25,000");
  await expect(row.locator("td").last()).toHaveText("1");
  await expect(page.locator("[data-team-totals]")).toContainText("Deals won1");

  const res = await page.request.get(`/s/${subAccountId}/reporting/team/export?days=30`);
  expect(res.headers()["content-type"]).toContain("text/csv");
  expect(await res.text()).toContain('"TeamRep Owner","1","1","5"');
});
