import { expect, test } from "@playwright/test";
import { db, newWorkspace, sentTo, tick } from "./helpers";

// docs/ONBOARDING-REVAMP.md "Intake submitted alert": the agency adds alert emails in Agency settings; when a client's
// onboarding form is submitted the team's bell rings and the agency's address plus its alert emails are emailed once.
test("intake submitted: alert emails in Agency settings, the bell and the emails", async ({ page }) => {
  const { email: ownerEmail, agencyId, subAccountId: sub } = await newWorkspace(page, "Ialert");

  await page.goto(`/agency/${agencyId}/settings#alert-emails`);
  const card = page.locator("#alert-emails");
  await expect(card.getByText("No extra addresses yet.")).toBeVisible();
  await card.getByLabel("Add an email").fill("Ops-Desk@E2E.test");
  await card.getByRole("button", { name: "Add" }).click();
  await expect(card.getByTestId("alert-emails")).toContainText("ops-desk@e2e.test");
  await card.getByLabel("Add an email").fill("ops@localhost");
  await card.getByRole("button", { name: "Add" }).click();
  await expect(page.getByText(/isn't a valid email address/).first()).toBeVisible();
  await card.getByLabel("Add an email").fill("lead-desk@e2e.test");
  await card.getByRole("button", { name: "Add" }).click();
  await expect(card.getByTestId("alert-emails")).toContainText("lead-desk@e2e.test");
  await card.getByRole("button", { name: "Remove lead-desk@e2e.test" }).click();
  await expect(card.getByTestId("alert-emails")).not.toContainText("lead-desk@e2e.test");
  const [row] = await db<{ emails: string[] }[]>`select emails from agency_alert_settings where agency_id = ${agencyId}`;
  expect(row!.emails).toEqual(["ops-desk@e2e.test"]);

  // The client submits their onboarding form.
  await db`insert into client_intake (agency_id, sub_account_id, status, submitted_at) values (${agencyId}, ${sub}, 'submitted', now())
           on conflict (sub_account_id) do update set status = 'submitted', submitted_at = now()`;

  // Nobody is assigned to the account: the owner's bell rings, linking to the responses.
  await page.goto(`/s/${sub}/contacts`);
  const alert = page.getByRole("alert").filter({ hasText: "submitted their onboarding form" });
  await expect(alert).toBeVisible();
  await expect(alert.getByRole("link", { name: "See their responses" })).toHaveAttribute("href", `/s/${sub}/dashboard/onboarding?view=responses`);

  await tick();
  await tick();
  const mails = (await sentTo("resend")).filter((r) => String(r.body.subject).endsWith("submitted their onboarding form") && String(r.body.text).includes(sub));
  expect(mails.map((m) => (m.body.to as string[])[0]!.toLowerCase()).sort()).toEqual([ownerEmail.toLowerCase(), "ops-desk@e2e.test"].sort());
  expect(String(mails[0]!.body.text)).toContain(`/s/${sub}/dashboard/onboarding?view=responses`);
});
