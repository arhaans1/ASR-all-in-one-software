import { expect, test, type Locator } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Form answers on the contact page (docs/CONTACTS.md "Activity", docs/FORMS.md "Save answers on the contact"): every
// form saves its questions in the contact's custom fields (even one saved with the old switch off), shown in About
// (the Details tab on a phone) under their group; each "Form submitted" item in the timeline opens in place with every
// question and answer as sent and "Open submission"; the Forms chip shows only submissions.
const field = (id: string, kind: string, label: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind,
  label,
  placeholder: null,
  required: false,
  options: [],
  customFieldKey: null,
  param: null,
  showIf: null,
  ...extra,
});

async function openSection(section: Locator) {
  const toggle = section.getByRole("button").first();
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

test("contact record: form answers in About and in the timeline, with the submission page", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Answers");
  const fields = [
    field("name", "first_name", "First name", { required: true }),
    field("email", "email", "Email", { required: true }),
    field("dm", "radio", "Are you the decision maker?", { options: ["Yes", "No"] }),
    field("challenge", "textarea", "What's your biggest challenge?"),
  ];
  // An older form saved with "Save answers on the contact" off: the switch is gone and answers are always saved.
  const [form] = await db`insert into forms (agency_id, sub_account_id, name, fields, settings)
    values (${agencyId}, ${subAccountId}, 'Qualification', ${db.json(fields)}, ${db.json({ validateLeads: false, saveAnswers: false, answersGroup: "form" })}) returning id`;
  const formId = form!.id as string;

  // The builder no longer has the switch, only where the answers show; saving maps each question to a contact field.
  await page.goto(`/s/${subAccountId}/forms/${formId}`);
  await expect(page.getByText("Save answers on the contact")).toHaveCount(0);
  await page.getByLabel("Show them on the contact under").selectOption({ label: "Qualifying details" });
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  const [saved] = await db<{ fields: { id: string; customFieldKey: string | null }[] }[]>`select fields from forms where id = ${formId}`;
  const keyOf = (id: string) => saved!.fields.find((f) => f.id === id)?.customFieldKey;
  expect(keyOf("dm")).toBeTruthy();
  expect(keyOf("challenge")).toBeTruthy();

  // A visitor fills it in.
  const visitor = await browser.newPage();
  await visitor.goto(`/f/${formId}`);
  await visitor.getByRole("textbox", { name: /^First name/ }).fill("Kavya");
  await visitor.getByRole("textbox", { name: /^Email/ }).fill("kavya.answers@e2e.test");
  await visitor.getByRole("radio", { name: "Yes" }).check();
  await visitor.getByRole("textbox", { name: /biggest challenge/ }).fill("Getting leads\nthat actually pay");
  await visitor.getByRole("button", { name: "Submit" }).click();
  await expect(visitor.getByText("Thank you! We'll be in touch soon.")).toBeVisible();
  await visitor.close();

  const [contact] = await db<{ id: string; custom_fields: Record<string, unknown> }[]>`select id, custom_fields from contacts where email = 'kavya.answers@e2e.test'`;
  expect(contact!.custom_fields[keyOf("dm")!]).toBe("Yes");
  const [submission] = await db<{ id: string }[]>`select id from form_submissions where form_id = ${formId}`;

  // About: the answers under their group.
  await page.goto(`/s/${subAccountId}/contacts/${contact!.id}`);
  const about = page.locator('[data-zone="about"]');
  const group = about.locator('[data-section="Qualifying details"]');
  await openSection(group);
  await expect(group.getByRole("radio", { name: "Yes" })).toBeChecked();
  await expect(group.getByLabel("What's your biggest challenge?")).toHaveValue("Getting leads\nthat actually pay");

  // Timeline: the submission opens in place with every question and answer, and links to its page.
  const item = page.locator(`[data-activity-item="form"][data-submission="${submission!.id}"]`);
  const toggle = item.getByRole("button", { name: /Form submitted: Qualification/ });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const answers = item.locator("dl");
  await expect(answers).toContainText("Are you the decision maker?");
  await expect(answers).toContainText("Yes");
  await expect(answers.getByText("Getting leads\nthat actually pay")).toBeVisible();

  // The Forms chip shows only submissions (the contact also has the note the form left).
  await page.locator('nav[aria-label="Show activity"]').getByRole("link", { name: /^Forms/ }).click();
  await expect(page).toHaveURL(/activity=form/);
  await expect(page.locator("[data-activity-item]")).toHaveCount(await page.locator('[data-activity-item="form"]').count());
  await expect(page.locator('[data-activity-item="form"]')).toHaveCount(1);

  const again = item.getByRole("button", { name: /Form submitted/ });
  if ((await again.getAttribute("aria-expanded")) !== "true") await again.click();
  await item.getByRole("link", { name: "Open submission" }).click();
  await expect(page).toHaveURL(new RegExp(`/forms/${formId}/submissions/${submission!.id}$`));
  await expect(page.getByRole("heading", { name: "Kavya's answers" })).toBeVisible();
  const full = page.getByTestId("submission-answers");
  await expect(full).toContainText("Are you the decision maker?");
  await expect(full.getByText("Getting leads\nthat actually pay")).toBeVisible();
  await page.getByRole("link", { name: "Open contact" }).click();
  await expect(page).toHaveURL(new RegExp(`/contacts/${contact!.id}`));

  // On a phone: the answers are under the Details tab, and the timeline item opens the same way under Activity.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/s/${subAccountId}/contacts/${contact!.id}?tab=details`);
  const phoneGroup = page.locator('[data-zone="about"] [data-section="Qualifying details"]');
  await openSection(phoneGroup);
  await expect(phoneGroup.getByLabel("What's your biggest challenge?")).toHaveValue("Getting leads\nthat actually pay");
  await page.getByRole("radiogroup", { name: "Contact sections" }).getByText("Activity", { exact: true }).click();
  const phoneItem = page.locator('[data-activity-item="form"]');
  await phoneItem.getByRole("button", { name: /Form submitted/ }).click();
  await expect(phoneItem.getByRole("link", { name: "Open submission" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
