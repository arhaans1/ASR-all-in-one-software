import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/DUPLICATE.md: "Duplicate" on automations, forms, broadcasts and email templates opens a copy.
test("duplicate an automation, a form, a sent broadcast and an email template", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Dup");
  const [wf] = await db`insert into workflows (agency_id, sub_account_id, name, status, trigger, steps)
    values (${agencyId}, ${subAccountId}, 'Lead nurture', 'active', ${db.json({ type: "contact_created" })}, ${db.json([{ id: "s1", type: "add_tag", tag: "lead" }])}) returning id`;
  const [form] = await db`insert into forms (agency_id, sub_account_id, name, fields, settings)
    values (${agencyId}, ${subAccountId}, 'Free guide', ${db.json([{ id: "f1", kind: "email", label: "Your email", required: true, options: [] }])}, ${db.json({})}) returning id`;
  const [bc] = await db`insert into broadcasts (agency_id, sub_account_id, name, status, subject, body, recipients, sent_count)
    values (${agencyId}, ${subAccountId}, 'Diwali offer', 'sent', '20% off', 'Hi there', 12, 12) returning id`;
  const [tpl] = await db`insert into email_templates (agency_id, sub_account_id, name, subject, design)
    values (${agencyId}, ${subAccountId}, 'Newsletter', 'News', ${db.json({ blocks: [{ id: "h", type: "heading", text: "Hello", size: "large", align: "center" }] })}) returning id`;

  // Automation: a draft copy opens.
  await page.goto(`/s/${subAccountId}/automations/${wf!.id}`);
  await page.getByRole("button", { name: "Duplicate" }).click();
  await page.waitForURL((u) => /automations\/[0-9a-f-]{36}$/.test(u.pathname) && !u.pathname.endsWith(wf!.id));
  await expect(page.getByLabel("Workflow name")).toHaveValue("Lead nurture (copy)");
  await expect(page.getByText("Draft", { exact: true })).toBeVisible();

  // Form: the copy has the same question.
  await page.goto(`/s/${subAccountId}/forms/${form!.id}`);
  await page.getByRole("button", { name: "Duplicate" }).click();
  await page.waitForURL((u) => /forms\/[0-9a-f-]{36}$/.test(u.pathname) && !u.pathname.endsWith(form!.id));
  await expect(page.getByLabel("Form name")).toHaveValue("Free guide (copy)");
  const [copiedForm] = await db`select fields from forms where sub_account_id = ${subAccountId} and name = 'Free guide (copy)'`;
  expect(copiedForm!.fields).toEqual([expect.objectContaining({ kind: "email", label: "Your email" })]);

  // A sent broadcast: a fresh draft to edit and send again.
  await page.goto(`/s/${subAccountId}/broadcasts/${bc!.id}`);
  await page.getByRole("button", { name: "Duplicate" }).click();
  await page.waitForURL((u) => /broadcasts\/[0-9a-f-]{36}$/.test(u.pathname) && !u.pathname.endsWith(bc!.id));
  await expect(page.getByLabel("Broadcast name")).toHaveValue("Diwali offer (copy)");
  await expect(page.getByLabel("Subject")).toHaveValue("20% off");
  const [copiedBc] = await db`select status, recipients from broadcasts where sub_account_id = ${subAccountId} and name = 'Diwali offer (copy)'`;
  expect(copiedBc).toMatchObject({ status: "draft", recipients: 0 });

  // Email template.
  await page.goto(`/s/${subAccountId}/broadcasts/templates/${tpl!.id}`);
  await page.getByRole("button", { name: "Duplicate" }).click();
  await page.waitForURL((u) => /templates\/[0-9a-f-]{36}$/.test(u.pathname) && !u.pathname.endsWith(tpl!.id));
  await expect(page.getByLabel("Name (only your team sees this)")).toHaveValue("Newsletter (copy)");
});
