import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, tick, unique } from "./helpers";

test("funnel page form: the visitor becomes a tagged contact and the 'Form submitted' automation runs", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Funnel");

  // A lead magnet funnel: opt-in page with a popup form, a delivery page and its automations.
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Free guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Publish funnel" }).click();
  // The template's messages still have placeholder copy; publishing anyway is allowed.
  await page.getByRole("button", { name: "Publish anyway" }).click();
  await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();
  const optinUrl = await page.getByRole("link", { name: /Open the page/ }).first().getAttribute("href");

  // A visitor opts in on the live page.
  const visitor = await browser.newPage();
  const email = `${unique("lead")}@gmail.com`;
  await visitor.goto(optinUrl!);
  await visitor.getByRole("button", { name: "Get it free" }).click();
  const form = visitor.getByRole("dialog");
  await form.getByRole("textbox", { name: "Name*" }).fill("Priya Sharma");
  await form.getByRole("textbox", { name: "WhatsApp number*" }).fill("98450 12345");
  await form.getByRole("textbox", { name: "Email*" }).fill(email);
  await form.getByRole("checkbox").check();
  await form.getByRole("button", { name: "Send it to me" }).click();
  // The form sends them to the next step: the delivery page.
  await visitor.waitForURL(/free-guide-thank-you/);
  await expect(visitor.getByRole("heading", { name: /Here's your free/ })).toBeVisible();

  // The contact exists with the funnel's tag and the form's answers.
  const contact = await eventually(async () => (await db`select id, first_name, last_name, phone, tags from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");
  expect(contact).toMatchObject({ first_name: "Priya", last_name: "Sharma", phone: "+919845012345" });
  expect(contact.tags).toContain("fn-lm-optin");
  const [submission] = await db`select id from form_submissions where sub_account_id = ${subAccountId} and contact_id = ${contact.id}`;
  expect(submission).toBeTruthy();

  // "Form submitted" started W1; the runner then sends the delivery email.
  const [enrollment] = await db`select e.id, e.status, w.name from workflow_enrollments e join workflows w on w.id = e.workflow_id where e.contact_id = ${contact.id}`;
  expect(enrollment).toMatchObject({ name: "Free guide: W1 Delivery and 7-day nurture", status: "active" });
  await tick();
  const emailed = await eventually(async () => (await sentTo("ses")).find((r) => JSON.stringify(r.body).includes(email)), "the delivery email");
  const content = JSON.stringify(emailed.body);
  expect(content).toContain("Here's your free [guide]");
  // The single "Name" field was split, so the greeting uses the first name only.
  expect(content).toContain("Hi Priya,");
  const events = await db`select kind, detail::text from workflow_events where enrollment_id = ${enrollment!.id} order by created_at`;
  expect(events.map((e) => e.kind)).not.toContain("error");
  expect(events.map((e) => e.detail)).toEqual(expect.arrayContaining(["form_submitted", "Add tag “fn-lm-optin”", "Email: Here's your free [guide]"]));
  expect(events.at(-1)).toMatchObject({ kind: "waiting" });
  // The deal is on the funnel's pipeline at "Opted in".
  const [deal] = await db`select s.name from opportunities o join pipeline_stages s on s.id = o.stage_id where o.contact_id = ${contact.id}`;
  expect(deal?.name).toBe("Opted in");
  // The email shows in the contact's conversation.
  const [msg] = await db`select m.status, m.channel from messages m join conversations c on c.id = m.conversation_id where c.contact_id = ${contact.id} and m.channel = 'email'`;
  expect(msg).toMatchObject({ channel: "email" });
});
