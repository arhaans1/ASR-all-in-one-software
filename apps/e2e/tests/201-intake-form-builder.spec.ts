import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/ONBOARDING-REVAMP.md §9: each agency builds its clients' onboarding form in Client delivery. Built-in sections
// and questions can be renamed, reordered or removed; the agency adds its own. The Onboarding tab and the team's
// responses follow it, and removing an onboarding step removes its part of the form.
test("intake form builder: rename and remove built-in parts, add a section with own questions, the client's form follows", async ({ page }) => {
  const { agencyId, subAccountId: sub } = await newWorkspace(page, "Form");

  await page.goto(`/agency/${agencyId}/client-delivery`);
  await page.getByRole("button", { name: "Copy this starter" }).click();
  await expect(page.getByText("Built-in form: your first save makes it your own")).toBeVisible();
  await expect(page.getByTestId(/^intake-section-\d+$/)).toHaveCount(10);

  // Your details → "About you", without the pincode.
  const details = page.getByTestId("intake-section-0");
  await details.getByLabel("Section title").fill("About you");
  await details.getByRole("button", { name: "Edit the questions of About you" }).click();
  await details.getByRole("button", { name: "Remove Pincode" }).click();
  // The domain's login questions can't be removed, the section can.
  const domain = page.getByTestId("intake-section-2");
  await domain.getByRole("button", { name: "Edit the questions of Your domain" }).click();
  await expect(domain.getByRole("button", { name: "Remove Registrar password" })).toHaveCount(0);
  await expect(domain.getByRole("button", { name: "Remove Domain name" })).toBeVisible();

  // A new section with a required long answer and a several-choice question.
  await page.getByLabel("Add a section").selectOption("new");
  const goals = page.getByTestId("intake-section-10");
  await goals.getByLabel("Section title").fill("Your goals");
  await goals.getByLabel("Add a question to Your goals").selectOption("textarea");
  await goals.getByTestId("intake-field-10-0").getByLabel("Question label").fill("Main goal");
  await goals.getByLabel("Main goal is required").check();
  await goals.getByLabel("Add a question to Your goals").selectOption("multiselect");
  await goals.getByTestId("intake-field-10-1").getByLabel("Question label").fill("Where you sell");
  await goals.getByLabel("Choices for Where you sell").fill("Instagram\nYouTube");
  await page.getByRole("button", { name: "Save form" }).click();
  await expect(page.getByText("Onboarding form saved.")).toBeVisible();
  const [row] = await db<{ form: { key: string; title: string; fields: { key: string; options?: { value: string }[] }[] }[] }[]>`select intake_form as form from agency_delivery where agency_id = ${agencyId}`;
  expect(row!.form.map((s) => s.key)).toEqual(["contact", "business", "domain", "payment", "meta", "audience", "method", "positioning", "offer", "starting", "sec_your_goals"]);
  expect(row!.form[0]!.title).toBe("About you");
  expect(row!.form[0]!.fields.map((f) => f.key)).not.toContain("pincode");
  expect(row!.form[10]!.fields.map((f) => [f.key, f.options?.map((o) => o.value) ?? null])).toEqual([
    ["f_main_goal", null],
    ["f_where_you_sell", ["instagram", "youtube"]],
  ]);

  // No domain step: the domain section leaves the client's form.
  await page.getByRole("button", { name: "Remove Share your domain login or DNS access" }).click();
  await page.getByRole("button", { name: "Save steps" }).click();
  await expect(page.getByText("Onboarding steps saved.")).toBeVisible();

  // The Onboarding tab follows the form.
  await page.goto(`/s/${sub}/dashboard/onboarding`);
  const wizard = page.getByTestId("intake-wizard");
  const steps = wizard.getByRole("list", { name: "Steps" }).getByRole("button");
  await expect(steps).toHaveText([/About you/, /Business/, /Payment/, /Meta access/, /A\. Who you help/, /B\. Your method/, /C\. Difference/, /D\. Offer & proof/, /Your goals/, /Files/]);
  await expect(page.getByLabel("Pincode")).toHaveCount(0);
  await steps.filter({ hasText: "Your goals" }).click();
  await expect(wizard.getByRole("heading", { name: "Your goals" })).toBeVisible();
  await page.getByLabel(/Main goal/).fill("50 sales calls a month");
  await wizard.getByLabel("YouTube").check();
  await expect(wizard.getByText("Saved", { exact: true })).toBeVisible();
  await expect
    .poll(async () => (await db<{ answers: Record<string, Record<string, unknown>> }[]>`select answers from client_intake where sub_account_id = ${sub}`)[0]?.answers.sec_your_goals)
    .toEqual({ f_main_goal: "50 sales calls a month", f_where_you_sell: ["youtube"] });

  // The team's responses show the agency's questions with their answers.
  await page.goto(`/s/${sub}/dashboard/onboarding?view=responses`);
  await expect(page.getByText("Your goals").first()).toBeVisible();
  await expect(page.getByText("50 sales calls a month")).toBeVisible();
  await expect(page.getByText("YouTube", { exact: true })).toBeVisible();
});
