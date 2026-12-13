import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

/**
 * An automation's "Send email" step has "Insert field": the merge field goes in where you were typing (the email, the
 * subject), and the email designer has the same menu for its blocks.
 */
test("Send email step: Insert field puts merge fields at the cursor in the email, the subject and the designer", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "InsertField");
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Booking follow-up");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  const workflowId = page.url().split("/").pop()!;

  await page.getByRole("button", { name: "Add step" }).first().click();
  await page.getByRole("menuitem", { name: "Send email" }).click();

  // The email: type, then insert at the cursor.
  const body = page.getByLabel("Email", { exact: true });
  await body.fill("Hi ");
  await body.press("End");
  await page.getByRole("button", { name: "Insert field", exact: true }).click();
  await page.getByRole("menuitem", { name: /^First name/ }).click();
  await expect(body).toHaveValue("Hi {{contact.first_name | there}}");
  await body.press("End");
  await body.pressSequentially(", your call is at ");
  await page.getByRole("button", { name: "Insert field", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Date and time/ }).click();
  await body.press("End");
  await body.pressSequentially(". Join: ");
  await page.getByRole("button", { name: "Insert field", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Meet \/ Zoom link/ }).click();
  await expect(body).toHaveValue("Hi {{contact.first_name | there}}, your call is at {{appointment.start_time}}. Join: {{appointment.meeting_link}}");

  // The subject: the menu goes where you were last typing.
  const subject = page.getByLabel("Subject");
  await subject.fill("Booked, ");
  await subject.press("End");
  await page.getByRole("button", { name: "Insert field", exact: true }).click();
  await page.getByRole("menuitem", { name: /^First name/ }).click();
  await expect(subject).toHaveValue("Booked, {{contact.first_name | there}}");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Workflow saved.").first()).toBeVisible();
  const steps = async () => (await db<{ steps: { type: string; subject: string; body: string }[] }[]>`select steps from workflows where id = ${workflowId}`)[0]!.steps;
  await expect.poll(async () => (await steps())[0]).toMatchObject({ type: "send_email", subject: "Booked, {{contact.first_name | there}}", body: expect.stringContaining("{{appointment.meeting_link}}") });

  // The designer (the step closes on save: open it again): pick a block's text, then Insert field.
  await page.getByText("Email: Booked, {{contact.first_name | there}}").click();
  await page.getByRole("button", { name: "Design email…" }).click();
  const designer = page.getByRole("dialog");
  const text = designer.getByRole("textbox", { name: "Text", exact: true }).first();
  await text.click();
  await text.press("End");
  await designer.getByRole("button", { name: "Insert field", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Phone/ }).click();
  await expect(text).toHaveValue(/\{\{contact\.phone\}\}$/);
});
