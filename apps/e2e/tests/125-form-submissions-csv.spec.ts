import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/FORMS.md "Export submissions": the Submissions page downloads every submission as a CSV.
test("forms: export submissions as CSV", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Export");
  const [form] = await db`insert into forms (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'Free guide') returning id`;
  await db`insert into form_submissions (agency_id, sub_account_id, form_id, answers, tracking, created_at) values
    (${agencyId}, ${subAccountId}, ${form!.id}, ${db.json([{ label: "Name", value: "Asha" }, { label: "Email", value: "asha@example.com" }])}, ${db.json({ utm_source: "facebook" })}, now() - interval '1 day'),
    (${agencyId}, ${subAccountId}, ${form!.id}, ${db.json([{ label: "Name", value: "Ravi, Kumar" }, { label: "Email", value: "ravi@example.com" }])}, ${db.json({})}, now())`;

  await page.goto(`/s/${subAccountId}/forms/${form!.id}/submissions`);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export CSV" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^free-guide-submissions-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = (await (await download.createReadStream()).toArray()).join("");
  const lines = csv.replace(/^﻿/, "").split("\r\n");
  expect(lines[0]).toBe("Submitted,Name,Email,Disqualified,UTM source,Contact");
  expect(lines[1]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2},"Ravi, Kumar",ravi@example.com,,,$/);
  expect(lines[2]).toMatch(/,Asha,asha@example.com,,facebook,$/);
});
