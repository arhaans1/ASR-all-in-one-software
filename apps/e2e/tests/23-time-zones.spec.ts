import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, tick, unique } from "./helpers";

// The app's server runs in UTC; every time a person sees is in the account's time zone (India by default).
const ist = (d: Date, opts: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" }) => new Intl.DateTimeFormat("en-IN", { ...opts, timeZone: "Asia/Kolkata" }).format(d);

test("times show in the account's time zone: notes, History, form submissions and the workflow log (with seconds; a Wait's end not in UTC)", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Zones");

  // A lead magnet funnel; a visitor opts in, which starts its automation (it ends on a Wait).
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Free guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Publish funnel" }).click();
  await page.getByRole("button", { name: "Publish anyway" }).click();
  const optinUrl = await page.getByRole("link", { name: /Open the page/ }).first().getAttribute("href");
  const visitor = await browser.newPage();
  const email = `${unique("zone")}@gmail.com`;
  await visitor.goto(optinUrl!);
  await visitor.getByRole("button", { name: "Get it free" }).click();
  const form = visitor.getByRole("dialog");
  await form.getByRole("textbox", { name: "Name*" }).fill("Asha Rao");
  await form.getByRole("textbox", { name: "WhatsApp number*" }).fill("98450 54321");
  await form.getByRole("textbox", { name: "Email*" }).fill(email);
  await form.getByRole("checkbox").check();
  await form.getByRole("button", { name: "Send it to me" }).click();
  await visitor.waitForURL(/free-guide-thank-you/);
  const contact = await eventually(async () => (await db`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");
  await tick();
  const waiting = await eventually(
    async () => (await db`select e.created_at, e.workflow_id, e.detail from workflow_events e where e.contact_id = ${contact.id} and e.kind = 'waiting'`)[0],
    "the Wait",
  );

  // Form submissions list.
  const [submission] = await db`select form_id, created_at from form_submissions where contact_id = ${contact.id}`;
  await page.goto(`/s/${subAccountId}/forms/${submission!.form_id}/submissions`);
  await expect(page.getByText(ist(submission!.created_at)).first()).toBeVisible();

  // The workflow's Activity: seconds, and the Wait's end in IST (the runner stores it in UTC).
  await page.goto(`/s/${subAccountId}/automations/${waiting.workflow_id}`);
  const row = page.getByRole("listitem").filter({ hasText: "waiting" }).first();
  await expect(row).toContainText(ist(waiting.created_at, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", second: "2-digit" }));
  await expect(row).toContainText("(until ");
  await expect(row).not.toContainText("UTC");
  await expect(row.getByRole("button", { name: "Stop for this contact" })).toBeVisible();

  // A note on the contact, and its History entry.
  await page.goto(`/s/${subAccountId}/contacts/${contact.id}`);
  await page.getByPlaceholder(/note/i).first().fill("Prefers mornings");
  await page.getByRole("button", { name: /Add note|Save note/ }).first().click();
  await expect(page.getByText("Prefers mornings").first()).toBeVisible();
  const [note] = await db`select created_at from contact_notes where contact_id = ${contact.id}`;
  await page.reload();
  // The timeline groups by day and shows each item's time (in IST); the change log is under "Changes".
  await expect(page.getByText(ist(note!.created_at, { hour: "numeric", minute: "2-digit" })).first()).toBeVisible();
  await page.getByRole("link", { name: /^Changes/ }).click();
  await expect(page).toHaveURL(/activity=changes/);
  const [logged] = await db`select created_at from audit_log where entity_type = 'contact_notes' and sub_account_id = ${subAccountId} order by created_at desc limit 1`;
  await expect(page.getByText(ist(logged!.created_at)).first()).toBeVisible();
});
