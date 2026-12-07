import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, tick } from "./helpers";

// docs/AUTOMATIONS-MCP.md "Manual actions": the step waits in Contacts → Manual actions until the team marks it done.
test("automations: a manual call waits in the queue, and Mark done lets the automation carry on", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "ManualAct");
  const [c] = await db`insert into contacts (agency_id, sub_account_id, first_name, phone, email)
    values (${agencyId}, ${subAccountId}, 'Meera', '+919812345678', 'meera@example.com') returning id`;
  const steps = [
    { id: "m1", type: "manual_action", kind: "call", title: "Call {{contact.first_name}} about the masterclass", instructions: "Offer the 1:1 call.", assignTo: "none", userId: "" },
    { id: "t1", type: "add_tag", tag: "called" },
  ];
  const [wf] = await db`insert into workflows (agency_id, sub_account_id, name, status, trigger, steps)
    values (${agencyId}, ${subAccountId}, 'Masterclass follow-up', 'active', ${db.json({ type: "tag_added", tag: "never" })}, ${db.json(steps)}) returning id`;

  // The builder shows the step's settings.
  await page.goto(`/s/${subAccountId}/automations/${wf!.id}`);
  await expect(page.getByText("Manual call: Call {{contact.first_name}} about the masterclass").first()).toBeVisible();

  await db`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id) values (${agencyId}, ${subAccountId}, ${wf!.id}, ${c!.id})`;
  await tick();
  await eventually(async () => {
    const [r] = await db`select count(*)::int as n from manual_actions where workflow_id = ${wf!.id} and status = 'pending'`;
    return r!.n === 1;
  }, "the manual action");

  // From the contacts list, with the count.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("link", { name: /Manual actions\s*1/ }).click();
  await page.waitForURL(/manual-actions/);
  const card = page.locator("[data-manual-action]");
  await expect(card.getByRole("heading", { name: "Call Meera about the masterclass" })).toBeVisible();
  await expect(card.getByText("Offer the 1:1 call.")).toBeVisible();
  await expect(card.getByRole("link", { name: "Call" })).toHaveAttribute("href", "tel:+919812345678");
  await expect(card.getByRole("link", { name: "WhatsApp" })).toHaveAttribute("href", "https://wa.me/919812345678");
  await expect(card.getByRole("link", { name: "Masterclass follow-up" })).toBeVisible();

  // Still waiting: nothing happens on the next tick.
  await tick();
  const [before] = await db`select tags from contacts where id = ${c!.id}`;
  expect(before!.tags).not.toContain("called");

  await card.getByLabel("What happened").fill("Booked for Friday");
  await card.getByRole("button", { name: /^Mark done/ }).click();
  await expect(page.getByText("Marked done. The automation carries on.")).toBeVisible();
  await expect(page.getByText("Nothing to do")).toBeVisible();

  await tick();
  await eventually(async () => {
    const [r] = await db`select tags from contacts where id = ${c!.id}`;
    return (r!.tags as string[]).includes("called");
  }, "the automation carried on");
  const events = await db`select detail from workflow_events where workflow_id = ${wf!.id} order by created_at, id`;
  expect(events.map((e) => e.detail)).toContain("Manual call done by ManualAct Owner: “Booked for Friday”");

  // Done tab: who and the note.
  await page.getByRole("tab", { name: "Done" }).click();
  await expect(page.getByText("“Booked for Friday”")).toBeVisible();
  await expect(page.getByText(/ManualAct Owner, /)).toBeVisible();
});
