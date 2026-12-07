import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/ONBOARDING-REVAMP.md §3: the onboarding form as a horizontal stepper, in the agreed order, saving as you type;
// examples from Section A on, four pillar rows from the start, and the Meta step's partner link and guide.
test("onboarding wizard: steps in order with Next and Back, answers save and the step survives a reload; examples, pillar rows, Meta guide", async ({ page }) => {
  const { subAccountId: sub } = await newWorkspace(page, "Wizard");
  await page.goto(`/s/${sub}/dashboard/onboarding`);
  const wizard = page.getByTestId("intake-wizard");
  const steps = wizard.getByRole("list", { name: "Steps" }).getByRole("button");
  await expect(steps).toHaveText([/Your details/, /Business/, /Domain/, /Payment/, /Meta access/, /A\. Who you help/, /B\. Your method/, /C\. Difference/, /D\. Offer & proof/, /Files/]);
  await expect(wizard.getByText("Step 1 of 10")).toBeVisible();
  await expect(wizard.getByRole("button", { name: "Back" })).toBeDisabled();

  // Autosave, then Next.
  await page.getByLabel("First name").fill("Anita");
  await expect(wizard.getByText("Saved", { exact: true })).toBeVisible();
  await wizard.getByRole("button", { name: "Next" }).click();
  await expect(wizard.getByRole("heading", { name: "Your business" })).toBeVisible();
  await expect(page).toHaveURL(/step=business/);
  await page.reload();
  await expect(wizard.getByRole("heading", { name: "Your business" })).toBeVisible();
  await wizard.getByRole("button", { name: "Back" }).click();
  await expect(page.getByLabel("First name")).toHaveValue("Anita");
  const [row] = await db<{ answers: { contact?: { firstName?: string } } }[]>`select answers from client_intake where sub_account_id = ${sub}`;
  expect(row!.answers.contact?.firstName).toBe("Anita");

  // The Meta step: the partner link and "Show me the process".
  await steps.filter({ hasText: "Meta" }).click();
  await expect(wizard.getByRole("link", { name: /Open Meta Business settings/ })).toHaveAttribute("href", "https://business.facebook.com/settings/partners");
  await wizard.getByRole("button", { name: "Show me the process" }).click();
  const guide = page.getByRole("dialog");
  await expect(guide.getByText("1 of 5: Open Business settings")).toBeVisible();
  for (const title of ["Go to Partners", "Enter our Business ID", "Give full control", "Save, then tick the box here"]) {
    await guide.getByRole("button", { name: "Next" }).click();
    await expect(guide.getByText(`: ${title}`)).toBeVisible();
    await expect(guide.getByRole("img", { name: /.+/ })).toBeVisible();
  }
  await expect(guide.getByText("That's it")).toBeVisible();
  await page.keyboard.press("Escape");

  // Section A has examples; Section B opens with four pillar rows, each with an example.
  await wizard.getByRole("button", { name: "Next" }).click();
  await expect(wizard.getByRole("heading", { name: "A. Who you help" })).toBeVisible();
  await expect(page.getByLabel("1. Who do you help, and with what?")).toHaveAttribute("placeholder", /^e\.g\. /);
  await wizard.getByRole("button", { name: "Next" }).click();
  for (let i = 1; i <= 4; i++) await expect(page.getByLabel(`Pillar, row ${i}`)).toHaveAttribute("placeholder", /^e\.g\. /);
  await expect(page.getByLabel("Pillar, row 5")).toHaveCount(0);
  await page.getByLabel("Pillar, row 1").fill("Clarity");
  await expect(wizard.getByText("Saved", { exact: true })).toBeVisible();

  // The last step is the files, with Submit.
  await steps.filter({ hasText: "Files" }).click();
  await expect(wizard.getByText("Step 10 of 10")).toBeVisible();
  await expect(wizard.getByRole("button", { name: "Submit" })).toBeVisible();
  await expect(wizard.getByRole("button", { name: "Next" })).toHaveCount(0);

  // A step can be opened from a link (the checklist on the locked Project overview uses ?step=).
  await page.goto(`/s/${sub}/dashboard/onboarding?step=domain`);
  await expect(wizard.getByRole("heading", { name: "Your domain" })).toBeVisible();
});
