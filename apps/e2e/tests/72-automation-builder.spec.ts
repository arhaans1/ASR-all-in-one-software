import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, tick } from "./helpers";

async function addStep(page: Page, type: string, button = "Add step") {
  await page.getByRole("button", { name: button, exact: true }).click();
  await page.getByRole("menuitem", { name: type, exact: true }).click();
}

async function addContact(page: Page, subAccountId: string, first: string, tags: string) {
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill(first);
  await dialog.getByLabel("Tags").fill(tags);
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();
  const [c] = await db<{ id: string }[]>`select id from contacts where sub_account_id = ${subAccountId} and first_name = ${first}`;
  return c!.id;
}

test("Automation builder: a tag starts a workflow of note, task, field update and an If / else (deal or tag), built and reordered in the editor", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Flows");
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("VIP welcome");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  const workflowId = page.url().split("/").pop()!;

  await page.getByLabel("Trigger").selectOption({ label: "Tag added" });
  await page.locator("#trig-tag").fill("vip");

  // Task first, then the note; the note is moved up to step 1.
  await addStep(page, "Create task");
  await page.getByLabel(/^Task/).fill("Call {{contact.first_name}}");
  await page.getByLabel("Due in").fill("2");
  await page.getByLabel("Due unit").selectOption("days");
  await addStep(page, "Add note");
  await page.getByLabel(/^Note/).fill("VIP: {{contact.first_name}} joined");
  await expect(page.getByRole("button", { name: "Move step 1 up" })).toBeDisabled();
  await page.getByRole("button", { name: "Move step 2 up" }).click();

  await addStep(page, "Update contact field");
  await page.getByLabel("Field", { exact: true }).selectOption({ label: "Source" });
  await page.getByLabel("New value").fill("VIP list");

  await addStep(page, "If / else");
  await page.getByLabel("If", { exact: true }).selectOption({ label: "they have the tag" });
  await page.getByLabel("Tag", { exact: true }).last().fill("paid");
  await addStep(page, "Create deal", "Add step (yes)");
  await page.getByLabel("Pipeline").selectOption({ index: 1 });
  await expect(page.getByLabel("Stage")).not.toHaveValue("");
  await page.getByLabel("Deal name").fill("VIP {{contact.first_name}}");
  await page.getByLabel("Value", { exact: true }).fill("5000");
  await addStep(page, "Add tag", "Add step (no)");
  await page.getByLabel("Tag", { exact: true }).last().fill("needs-offer");

  // A step added by mistake, then removed.
  await addStep(page, "Wait");
  await page.getByRole("button", { name: "Remove step 5" }).click();

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Workflow saved.")).toBeVisible();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Workflow is on. New events will enroll contacts.")).toBeVisible();

  const [wf] = await db<{ status: string; trigger: { type: string; tag: string }; steps: { type: string; yes?: { type: string }[]; no?: { type: string }[] }[] }[]>`
    select status, trigger, steps from workflows where id = ${workflowId}`;
  expect(wf!.status).toBe("active");
  expect(wf!.trigger).toMatchObject({ type: "tag_added", tag: "vip" });
  expect(wf!.steps.map((s) => s.type)).toEqual(["add_note", "create_task", "update_field", "if_else"]);
  expect(wf!.steps[3]!.yes!.map((s) => s.type)).toEqual(["create_opportunity"]);
  expect(wf!.steps[3]!.no!.map((s) => s.type)).toEqual(["add_tag"]);

  // After a reload, the steps read back as they were built.
  await page.reload();
  for (const text of ["Note: VIP: {{contact.first_name}} joined", "Task: Call {{contact.first_name}}"]) await expect(page.getByText(text, { exact: false }).first()).toBeVisible();

  const asha = await addContact(page, subAccountId, "Asha", "vip, paid");
  const bala = await addContact(page, subAccountId, "Bala", "vip");
  await tick();
  await tick();

  const note = async (id: string) => (await db<{ body: string }[]>`select body from contact_notes where contact_id = ${id}`).map((n) => n.body);
  expect(await note(asha)).toContain("VIP: Asha joined");
  expect(await note(bala)).toContain("VIP: Bala joined");
  const [task] = await db<{ title: string; days: number }[]>`select title, round(extract(epoch from due_at - now()) / 86400)::int as days from contact_tasks where contact_id = ${asha}`;
  expect(task).toMatchObject({ title: "Call Asha", days: 2 });
  const people = await db<{ first_name: string; source: string; tags: string[] }[]>`select first_name, source, tags from contacts where id in (${asha}, ${bala}) order by first_name`;
  expect(people.map((p) => p.source)).toEqual(["VIP list", "VIP list"]);
  expect(people[1]!.tags).toContain("needs-offer");
  expect(people[0]!.tags).not.toContain("needs-offer");
  const deals = await db<{ title: string; value: string; contact_id: string }[]>`select title, value, contact_id from opportunities where sub_account_id = ${subAccountId}`;
  expect(deals.map((d) => [d.title, Number(d.value), d.contact_id])).toEqual([["VIP Asha", 5000, asha]]);

  // The workflow page counts both as done.
  await page.goto(`/s/${subAccountId}/automations/${workflowId}`);
  await expect(page.getByText("Asha").first()).toBeVisible();
  await expect(page.getByText("Bala").first()).toBeVisible();
  const done = await db<{ n: number }[]>`select count(*)::int n from workflow_events where workflow_id = ${workflowId} and kind = 'completed'`;
  expect(done[0]!.n).toBe(2);
});

test("Automation builder: Start another automation and a random A/B split", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Handoff");
  await db`insert into workflows (agency_id, sub_account_id, name, status, trigger, steps)
    values (${agencyId}, ${subAccountId}, 'Nurture', 'active', '{"type":"tag_added","tag":"never"}'::jsonb, '[{"id":"n","type":"add_tag","tag":"nurtured"}]'::jsonb)`;
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Hand-off");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  const workflowId = page.url().split("/").pop()!;
  await page.getByLabel("Trigger").selectOption({ label: "Tag added" });
  await page.locator("#trig-tag").fill("hot");

  await addStep(page, "Start another automation");
  // The list has the account's other automations, not this one.
  await expect(page.getByLabel("Automation").locator("option")).toHaveText(["Choose…", "Nurture"]);
  await page.getByLabel("Automation").selectOption({ label: "Nurture" });
  await addStep(page, "If / else");
  await page.getByLabel("If", { exact: true }).selectOption({ label: "a random split (A/B test)" });
  await expect(page.getByLabel(/^Split/)).toHaveValue("50");
  await addStep(page, "Add tag", "Add step (yes)");
  await page.getByLabel("Tag", { exact: true }).last().fill("version-a");
  await addStep(page, "Add tag", "Add step (no)");
  await page.getByLabel("Tag", { exact: true }).last().fill("version-b");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Workflow saved.")).toBeVisible();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Workflow is on. New events will enroll contacts.")).toBeVisible();

  const [wf] = await db<{ steps: { type: string; workflowId?: string; condition?: string; value?: string }[] }[]>`select steps from workflows where id = ${workflowId}`;
  expect(wf!.steps.map((s) => [s.type, s.condition ?? null, s.value ?? null])).toEqual([["start_workflow", null, null], ["if_else", "random", "50"]]);

  const lead = await addContact(page, subAccountId, "Hari", "hot");
  await tick();
  await tick();
  const [c] = await db<{ tags: string[] }[]>`select tags from contacts where id = ${lead}`;
  expect(c!.tags).toContain("nurtured");
  expect(c!.tags.filter((t) => t.startsWith("version-"))).toHaveLength(1);
});
