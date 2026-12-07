import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

// docs/AUTOMATIONS-MCP.md "object_record": the "Custom object record added or changed" trigger, set up in the builder
// (object, "changes", one field), starts for the record's contact when that field changes (not another field).
test("custom object record trigger: editing the chosen field of a linked record starts the automation", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "ObjTrigger");
  const fields = [
    { key: "premium", label: "Premium", type: "monetary", options: [] },
    { key: "plan", label: "Plan", type: "select", options: ["Health", "Life"] },
  ];
  const [obj] = await db<{ id: string }[]>`insert into custom_objects (agency_id, sub_account_id, key, name, plural_name, primary_label, fields)
    values (${agencyId}, ${subAccountId}, 'policy', 'Policy', 'Policies', 'Policy number', ${db.json(fields)}) returning id`;
  const [contact] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Asha', 'asha.objtrigger@example.com') returning id`;
  const [rec] = await db<{ id: string }[]>`insert into custom_object_records (agency_id, sub_account_id, object_id, name, values)
    values (${agencyId}, ${subAccountId}, ${obj!.id}, 'POL-7', ${db.json({ premium: 10000, plan: "Health" })}) returning id`;
  await db`insert into custom_object_record_contacts (agency_id, sub_account_id, record_id, contact_id) values (${agencyId}, ${subAccountId}, ${rec!.id}, ${contact!.id})`;

  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Premium changed");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  await page.getByLabel("Trigger").selectOption({ label: "Custom object record added or changed" });
  await expect(page.getByLabel("Object", { exact: true })).toHaveValue(obj!.id); // the only object is picked
  await page.getByLabel("When", { exact: true }).selectOption({ label: "A record of the contact changes" });
  await page.getByLabel("Field", { exact: true }).selectOption({ label: "Premium" });
  await expect(page.getByText("{{record.name}}")).toBeVisible();
  await page.getByRole("button", { name: "Add step" }).first().click();
  await page.getByRole("menuitem", { name: "Add tag" }).click();
  await page.getByLabel("Tag", { exact: true }).fill("premium changed");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  const [wf] = await db<{ trigger: unknown }[]>`select trigger from workflows where sub_account_id = ${subAccountId} and name = 'Premium changed'`;
  expect(wf!.trigger).toEqual({ type: "object_record", objectId: obj!.id, event: "changed", field: "premium" });

  const runs = () => db`select 1 from workflow_enrollments e join workflows w on w.id = e.workflow_id where w.sub_account_id = ${subAccountId} and e.contact_id = ${contact!.id}`;
  // Another field changing starts nothing; the premium changing starts the run.
  await db`update custom_object_records set values = values || '{"plan":"Life"}'::jsonb where id = ${rec!.id}`;
  expect(await runs()).toHaveLength(0);
  await db`update custom_object_records set values = values || '{"premium":12500}'::jsonb where id = ${rec!.id}`;
  await eventually(async () => ((await runs()).length ? true : undefined), "the automation started");
});
