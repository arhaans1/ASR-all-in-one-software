import { expect, test } from "@playwright/test";
import { db, newWorkspace, tick, unique } from "./helpers";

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
  // A published page with a Reviews section stays without it until there's a review to show.
  const content = { theme: { primaryColor: "#0f766e", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [{ id: "r1", type: "reviews", heading: "Happy clients", limit: 6 }] };
  await db`insert into pages (agency_id, sub_account_id, title, slug, content, published_content, published_at) values (${agencyId}, ${subAccountId}, 'Clinic', 'clinic-reviews', ${db.json(content)}, ${db.json(content)}, now())`;
  const pageVisitor = await browser.newPage();
  await pageVisitor.goto(`/p/${subAccountId}/clinic-reviews`);
  await expect(pageVisitor.getByRole("heading", { name: "Happy clients" })).toHaveCount(0);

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
  // The page's Reviews section shows it too.
  // The live page is an edge-cached copy (docs/FUNNELS.md "Speed"): the tick purges it after a change, as within a minute live.
  await tick();
  await pageVisitor.reload();
  await expect(pageVisitor.getByRole("heading", { name: "Happy clients" })).toBeVisible();
  await expect(pageVisitor.getByText("“Clear advice and quick replies on WhatsApp.”")).toBeVisible();
  await expect(pageVisitor.getByText("Kavya M.")).toBeVisible();

  // Hidden again: gone from the page.
  await page.getByRole("button", { name: "Hide Kavya Menon's review" }).click();
  await expect(page.getByText("Hidden from your website.")).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByText("No reviews yet.")).toBeVisible();
});
