import { expect, test, type Page } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, tick, unique } from "./helpers";

async function fill(v: Page, formId: string, name: string, email: string, phone: string) {
  await v.goto(`/f/${formId}`);
  await v.getByRole("textbox", { name: /^First name/ }).fill(name);
  await v.getByRole("textbox", { name: /^Email/ }).fill(email);
  await v.getByRole("textbox", { name: /^Phone/ }).fill(phone);
  await v.getByRole("button", { name: /Submit|Send/ }).click();
}

test("form emails: the ticked team member is told about each response, the person gets the confirmation with their answers (once an hour), none for a disqualified one", async ({ page, browser }) => {
  const { email: owner, subAccountId } = await newWorkspace(page, "FormMail");

  await page.goto(`/s/${subAccountId}/forms`);
  await page.getByRole("button", { name: "New form" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Clinic enquiry");
  await page.getByRole("dialog").getByLabel("Accept responses right away").check();
  await page.getByRole("dialog").getByRole("button", { name: "Create form" }).click();
  await page.waitForURL(/forms\/[0-9a-f-]{36}/);
  const formId = /forms\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // A disqualify rule on a dropdown, to check no confirmation goes to a disqualified person.
  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByRole("menuitem", { name: "Dropdown" }).click();
  const editor = page.locator("li").filter({ has: page.getByText("Choices") }).last();
  await editor.getByLabel("Label").fill("Treatment");
  await editor.getByLabel("Choices").fill("Aligners\nJust browsing");
  await page.getByRole("button", { name: "Add rule" }).click();
  await page.getByLabel("Question", { exact: true }).selectOption({ label: "Treatment" });
  await page.getByLabel("Answer", { exact: true }).selectOption("Just browsing");

  await page.getByRole("checkbox", { name: new RegExp(owner.replace(/[.+]/g, "\\$&"), "i") }).check();

  // The confirmation needs a subject and a message.
  await page.getByRole("checkbox", { name: /Send a confirmation email/ }).check();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Confirmation email: add a subject")).toBeVisible();
  await page.getByLabel("Subject").fill("Thanks, {{contact.first_name | there}}!");
  await page.getByLabel("Message", { exact: true }).fill("Hi {{contact.first_name}},\n\nHere's what you sent us:\n\n{{form.answers}}\n\n{{location.name}}");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  const accountName = (await db<{ name: string }[]>`select name from sub_accounts where id = ${subAccountId}`)[0]!.name;

  // Emails are matched to this run's account and person, so the spec also passes against a database (and mail log) from an earlier run.
  // A response: the team member's email (platform email) and the person's confirmation (the account's own email).
  const v = await browser.newPage();
  const person = `${unique("anita")}@gmail.com`;
  await fill(v, formId, "Anita", person, "98450 22001");
  await expect(v.getByText(/Thank/).first()).toBeVisible();
  const contactId = (await eventually(async () => (await db<{ id: string }[]>`select id from contacts where sub_account_id = ${subAccountId} and email = ${person}`)[0], "the contact")).id;
  await tick();

  const alert = await eventually(async () => (await sentTo("resend")).find((r) => JSON.stringify(r.body).includes(`New response: Clinic enquiry (${accountName})`) && JSON.stringify(r.body).includes(`/s/${subAccountId}/contacts/`)), "the team email");
  expect(alert.body.to).toEqual([owner.toLowerCase()]);
  expect(alert.body.text).toContain("First name: Anita");
  expect(alert.body.text).toContain(`Email: ${person}`);
  expect(alert.body.text).toContain(`/s/${subAccountId}/contacts/${contactId}`);

  const confirmation = await eventually(async () => (await sentTo("ses")).find((r) => JSON.stringify(r.body).includes(person) && JSON.stringify(r.body).includes("Thanks, Anita!")), "the confirmation");
  const sent = JSON.stringify(confirmation.body);
  expect(sent).toContain("Hi Anita,");
  expect(sent).toContain("First name: Anita");
  expect(sent).toContain(accountName);
  expect(sent).not.toContain("{{");
  // It shows in the contact's conversation.
  await expect.poll(async () => (await db`select count(*)::int n from messages m join conversations c on c.id = m.conversation_id where c.contact_id = ${contactId} and m.direction = 'outbound' and m.subject = 'Thanks, Anita!'`)[0]!.n).toBe(1);

  // The same person again within the hour: the team hears about it, no second confirmation.
  await fill(v, formId, "Anita", person, "98450 22001");
  await expect(v.getByText(/Thank/).first()).toBeVisible();
  await expect.poll(async () => (await db`select count(*)::int n from form_submissions where form_id = ${formId}`)[0]!.n).toBe(2);
  await tick();
  await eventually(async () => (await sentTo("resend")).filter((r) => JSON.stringify(r.body).includes(`New response: Clinic enquiry (${accountName})`) && JSON.stringify(r.body).includes(`/s/${subAccountId}/contacts/`)).length === 2, "the second team email");
  await tick();
  expect((await sentTo("ses")).filter((r) => JSON.stringify(r.body).includes("Thanks, Anita!") && JSON.stringify(r.body).includes(person)).length).toBe(1);

  // A disqualified person: the team is told (marked), no confirmation.
  const browsing = `${unique("ravi")}@gmail.com`;
  await v.goto(`/f/${formId}`);
  await v.getByRole("textbox", { name: /^First name/ }).fill("Ravi");
  await v.getByRole("textbox", { name: /^Email/ }).fill(browsing);
  await v.getByRole("textbox", { name: /^Phone/ }).fill("98450 22002");
  await v.getByRole("combobox", { name: /Treatment/ }).selectOption("Just browsing");
  await v.getByRole("button", { name: /Submit|Send/ }).click();
  await expect.poll(async () => (await db`select count(*)::int n from form_submissions where form_id = ${formId}`)[0]!.n).toBe(3);
  await tick();
  const dq = await eventually(async () => (await sentTo("resend")).find((r) => JSON.stringify(r.body).includes(browsing)), "the disqualified response's team email");
  expect(dq.body.text).toContain("(disqualified by an answer)");
  await tick();
  expect((await sentTo("ses")).some((r) => JSON.stringify(r.body).includes(browsing))).toBe(false);
});
