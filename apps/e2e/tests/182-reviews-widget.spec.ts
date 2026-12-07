import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// docs/REPUTATION.md "Reviews widget": after rating, the customer writes a few words and allows them to be shown; the
// team shows the review; the signed-out reviews page lists it with the first name and initial only.
test("reputation: reviews widget shows a customer's allowed review after the team picks it", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "ReviewWidget");
  const [c] = await db`insert into contacts (agency_id, sub_account_id, first_name, last_name, email) values (${agencyId}, ${subAccountId}, 'Kavya', 'Menon', ${`${unique("kavya")}@example.com`}) returning id`;
  const token = `rw${unique("tok").replace(/[^A-Za-z0-9]/g, "")}xxxxxxxxxxxxxxxxxxxx`.slice(0, 40);
  await db`insert into reputation_requests (agency_id, sub_account_id, contact_id, channel, token) values (${agencyId}, ${subAccountId}, ${c!.id}, 'email', ${token})`;

  // Nothing shown yet.
  const visitor = await browser.newPage();
  await visitor.goto(`/reviews/${subAccountId}`);
  await expect(visitor.getByText("No reviews yet.")).toBeVisible();

  // Kavya rates 5, writes a few words and allows them on the website.
  const kavya = await browser.newPage();
  await kavya.goto(`/rate/${token}`);
  await kavya.getByRole("radio", { name: /^5\b/ }).check({ force: true });
  await kavya.getByRole("button", { name: "Send", exact: true }).click();
  await kavya.getByLabel(/Want to say a few words/).fill("Clear advice and quick replies on WhatsApp.");
  await kavya.getByLabel(/can show my first name, rating and these words/).check();
  await kavya.getByRole("button", { name: "Share" }).click();
  await expect(kavya.getByText(/Thanks for your words/)).toBeVisible();
  await expect(kavya.getByLabel(/Want to say a few words/)).toHaveCount(0);

  // The team shows it; the embed code is there to copy.
  await page.goto(`/s/${subAccountId}/reputation`);
  await expect(page.getByText("Clear advice and quick replies on WhatsApp.")).toBeVisible();
  await expect(page.getByLabel("Embed code")).toHaveValue(new RegExp(`<iframe src="[^"]*/reviews/${subAccountId}"`));
  await page.getByRole("button", { name: "Show Kavya Menon's review" }).click();
  await expect(page.getByText("Shown on your website.")).toBeVisible();

  await visitor.reload();
  await expect(visitor.getByText("“Clear advice and quick replies on WhatsApp.”")).toBeVisible();
  await expect(visitor.getByText("Kavya M.")).toBeVisible();
  await expect(visitor.getByLabel("5 out of 5 stars")).toBeVisible();
  await expect(visitor.getByText("Menon")).toHaveCount(0);

  // Hidden again: gone from the page.
  await page.getByRole("button", { name: "Hide Kavya Menon's review" }).click();
  await expect(page.getByText("Hidden from your website.")).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByText("No reviews yet.")).toBeVisible();
});
