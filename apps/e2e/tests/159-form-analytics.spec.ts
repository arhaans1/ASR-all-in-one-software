import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

// docs/FORMS.md "Analytics": the public form reports views, the first answer, each step and the submission; the
// form's Analytics page shows views, starts, submissions, conversion and how far people got.
test("form analytics: a visitor's view, start, steps and submission show on the Analytics page", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "FormStats");
  const fields = [
    { id: "name", kind: "first_name", label: "Your name", placeholder: null, required: true, options: [], customFieldKey: null, param: null, showIf: null },
    { id: "s2", kind: "page_break", label: "How to reach you", placeholder: null, required: false, options: [], customFieldKey: null, param: null, showIf: null },
    { id: "email", kind: "email", label: "Your email", placeholder: null, required: true, options: [], customFieldKey: null, param: null, showIf: null },
  ];
  const [form] = await db`insert into forms (agency_id, sub_account_id, name, fields) values (${agencyId}, ${subAccountId}, 'Enquiry', ${db.json(fields)}) returning id`;
  const formId = form!.id as string;

  // Someone who only looks, and someone who fills it in.
  for (const fill of [false, true]) {
    const visitor = await browser.newContext();
    const p = await visitor.newPage();
    await p.goto(`/f/${formId}`);
    await expect(p.getByLabel("Your name")).toBeVisible();
    if (fill) {
      await p.getByLabel("Your name").fill("Meera");
      await p.getByRole("button", { name: "Next" }).click();
      await p.getByLabel("Your email").fill("meera.stats@gmail.com");
      await p.getByRole("button", { name: "Submit" }).click();
      await expect(p.getByText(/thank/i).first()).toBeVisible();
    }
    await eventually(async () => {
      const [r] = await db`select count(*)::int as n, coalesce(bool_or(submitted), false) as sent from form_visits where form_id = ${formId}`;
      return r!.n === (fill ? 2 : 1) && r!.sent === fill;
    }, "form visits recorded");
    await visitor.close();
  }
  const rows = await db`select views, started, max_step, submitted from form_visits where form_id = ${formId} order by submitted`;
  expect(rows.map((r) => ({ ...r }))).toEqual([
    { views: 1, started: false, max_step: 1, submitted: false },
    { views: 1, started: true, max_step: 2, submitted: true },
  ]);

  await page.goto(`/s/${subAccountId}/forms/${formId}`);
  await page.getByRole("link", { name: "Analytics" }).click();
  await expect(page).toHaveURL(new RegExp(`/forms/${formId}/analytics`));
  const tiles = page.locator("[data-form-stats]");
  await expect(tiles).toContainText("Views");
  await expect(tiles).toContainText("2");
  await expect(tiles).toContainText("Conversion");
  await expect(tiles).toContainText("50.0%");
  const funnel = page.locator("[data-form-steps]");
  await expect(funnel.locator("[data-step-row]")).toHaveCount(3);
  await expect(funnel.locator("[data-step-row]").nth(1)).toContainText("How to reach you");
  await expect(funnel.locator("[data-step-row]").nth(2)).toContainText("Sent");
});
