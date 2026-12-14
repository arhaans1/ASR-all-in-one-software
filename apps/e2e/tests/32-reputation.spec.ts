import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, unique } from "./helpers";

test("reputation: a review request by email; a low rating asks what went wrong but still offers the review site; the team sees it", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Reviews");
  await page.goto(`/s/${subAccountId}/reputation`);
  await expect(page.getByRole("button", { name: 'QR code for "review link"' })).toHaveCount(0); // no link yet
  await page.getByLabel("Review link").fill("https://g.page/r/e2e-clinic/review");
  await page.getByLabel("Email subject").fill("How did we do?");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/saved/i).first()).toBeVisible();
  // A QR code of the review link, for customers at the counter.
  await page.reload();
  await page.getByRole("button", { name: 'QR code for "review link"' }).click();
  await expect(page.getByRole("dialog", { name: "QR code" }).locator("[data-qr-code]")).toBeVisible();
  await page.keyboard.press("Escape");

  // A contact with an email; Ask for a review from their page.
  const email = `${unique("rater")}@gmail.com`;
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("First name").fill("Meena");
  await add.getByLabel("Email").fill(email);
  await add.getByRole("button", { name: "Add contact" }).click();
  await expect(add).toBeHidden();
  const contact = await eventually(async () => (await db`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");
  await page.goto(`/s/${subAccountId}/contacts/${contact.id}`);
  // Reviews starts collapsed on the contact page (the right column); open it.
  await page.locator('[data-card="reviews"] h2 button').click();
  const ask = page.locator("form").filter({ has: page.getByRole("button", { name: "Ask for a review" }) });
  await ask.getByLabel("Send by").selectOption("email");
  await ask.getByRole("button", { name: "Ask for a review" }).click();

  // The email (built-in, through SES) carries the private rating link.
  const mail = await eventually(async () => (await sentTo("ses")).map((r) => JSON.stringify(r.body).replace(/\\\//g, "/")).find((b) => b.includes(email) && b.includes("/rate/")), "the review request email");
  expect(mail).toContain("How did we do?");
  const link = /https?:[^"\s\\]*\/rate\/[A-Za-z0-9._~-]+/.exec(mail)![0];

  // A second request within 7 days is refused.
  await page.reload();
  await ask.getByLabel("Send by").selectOption("email");
  await ask.getByRole("button", { name: "Ask for a review" }).click();
  await expect(page.getByText(/7 days|last week|already asked/i).first()).toBeVisible();
  expect((await db`select count(*)::int n from reputation_requests where contact_id = ${contact.id}`)[0]!.n).toBe(1);

  // Meena rates 2 stars: she's asked what went wrong, and the review site is still offered (no review gating).
  const meena = await browser.newPage();
  await meena.goto(link);
  await expect(meena.getByRole("heading", { name: /Hi Meena, how was your experience/ })).toBeVisible();
  await meena.getByRole("radio", { name: /^2\b/ }).check({ force: true });
  await meena.getByRole("button", { name: "Send", exact: true }).click();
  await expect(meena.getByRole("heading", { name: "Thank you, Meena!" })).toBeVisible();
  await meena.getByLabel(/What went wrong/).fill("Waited 40 minutes past my slot.");
  await meena.getByRole("button", { name: "Send to the team" }).click();
  await expect(meena.getByText("We've passed your note to the team.")).toBeVisible();
  const review = meena.getByRole("link", { name: "Write a review" });
  await expect(review).toBeVisible();

  // "Write a review" records the click and sends her to the review link.
  const go = await meena.request.get((await review.getAttribute("href"))!, { maxRedirects: 0 });
  expect(go.status()).toBeGreaterThanOrEqual(300);
  expect(go.status()).toBeLessThan(400);
  expect(go.headers()["location"]).toBe("https://g.page/r/e2e-clinic/review");

  // The first rating counts: the link now only thanks her.
  await meena.reload();
  await expect(meena.getByRole("radio")).toHaveCount(0);

  // The team: 1 sent, rated 2 stars, her note, and 1 to the review page.
  const [req] = await db`select rating, feedback, review_clicked_at, opened_at from reputation_requests where contact_id = ${contact.id}`;
  expect(req).toMatchObject({ rating: 2, feedback: "Waited 40 minutes past my slot." });
  expect(req!.review_clicked_at).not.toBeNull();
  await page.goto(`/s/${subAccountId}/reputation`);
  await expect(page.getByText("Waited 40 minutes past my slot.")).toBeVisible();
  await expect(page.getByLabel("2 out of 5 stars").first()).toBeVisible();
});
