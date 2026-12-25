import { expect, test } from "@playwright/test";
import { chooseTrigger, db, newWorkspace, sentTo, tick } from "./helpers";

test("Notify team: any mix of recipients, one email per person, with the lead's details", async ({ page }) => {
  const { email: ownerEmail, subAccountId } = await newWorkspace(page, "Notify");
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Hot lead alert");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  const workflowId = page.url().split("/").pop()!;
  await chooseTrigger(page, "Tag added");
  await page.locator("#trig-tag").fill("hot");

  await page.getByRole("button", { name: "Add step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Notify team", exact: true }).click();
  await expect(page.getByLabel("The account's admins")).toBeChecked();
  await page.getByLabel("These email addresses").check();
  await page.getByLabel("The contact's owner").check();
  // The owner is an admin too, and typed again here: they still get one email.
  await page.getByLabel("Emails").fill(`sales-desk@e2e.test, ${ownerEmail.toUpperCase()}`);
  await page.getByLabel("Send by").selectOption("both");
  await expect(page.getByText("No WhatsApp number is linked by QR code yet.")).toBeVisible();
  await page.getByLabel("Send by").selectOption("email");
  await page.getByLabel("Subject").fill("Hot lead: {{contact.first_name}}");
  await page.getByRole("textbox", { name: "Message" }).fill("Call them today.");
  await page.getByLabel("Include the lead's details").check();

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Workflow saved.")).toBeVisible();
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Workflow is on. New events will enroll contacts.")).toBeVisible();

  const [wf] = await db<{ steps: Record<string, unknown>[] }[]>`select steps from workflows where id = ${workflowId}`;
  expect(wf!.steps[0]).toMatchObject({ type: "notify_team", recipients: ["admins", "emails", "owner"], channel: "email", includeLead: true });

  // After a reload the boxes read back as saved.
  await page.reload();
  await page.getByRole("button", { name: /Step 1 · Notify team/ }).click();
  await expect(page.getByLabel("The contact's owner")).toBeChecked();
  await expect(page.getByLabel("These email addresses")).toBeChecked();
  await expect(page.getByLabel("The appointment's host")).not.toBeChecked();
  await expect(page.getByLabel("Include the lead's details")).toBeChecked();

  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Meera");
  await dialog.getByLabel("Email", { exact: true }).fill("meera.lead@e2e.test");
  await dialog.getByLabel("Tags").fill("hot");
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();
  await tick();
  await tick();

  const mails = (await sentTo("resend")).filter((r) => r.body.subject === "Hot lead: Meera");
  const to = mails.map((m) => (m.body.to as string[])[0]!.toLowerCase()).sort();
  expect(to).toEqual([ownerEmail.toLowerCase(), "sales-desk@e2e.test"].sort());
  const text = String(mails[0]!.body.text);
  expect(text).toContain("Call them today.");
  expect(text).toContain("Lead details");
  expect(text).toContain("Email: meera.lead@e2e.test");
  expect(text).toContain(`/s/${subAccountId}/contacts/`);

  // The run log counts the people emailed.
  const events = await db<{ detail: string }[]>`select detail from workflow_events where workflow_id = ${workflowId} and kind = 'step'`;
  expect(events.map((e) => e.detail).join(" ")).toContain("emailed 2");
});
