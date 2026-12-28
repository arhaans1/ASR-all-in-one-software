import { expect, test, type Page } from "@playwright/test";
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

// docs/ONBOARDING-REVAMP.md "Dismissing alerts".
async function submitted(page: Page, name: string) {
  const { agencyId, subAccountId: sub } = await newWorkspace(page, name);
  const add = (kind: string, title: string) => db`insert into team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link, email)
    select agency_id, sub_account_id, user_id, ${kind}, ${title}, 'B', link, false from team_notifications where sub_account_id = ${sub} and kind = 'intake_submitted' limit 1`;
  await db`insert into client_intake (agency_id, sub_account_id, status, submitted_at) values (${agencyId}, ${sub}, 'submitted', now())`;
  await add("onboarding_complete", "E2E finished onboarding");
  const unread = async () => (await db<{ kind: string }[]>`select kind from team_notifications where sub_account_id = ${sub} and read_at is null order by kind`).map((r) => r.kind);
  const banner = page.getByRole("alert").filter({ hasText: "submitted their onboarding form" });
  const finished = page.getByRole("alert").filter({ hasText: "finished onboarding" });
  return { sub, unread, banner, finished };
}

test("× on an alert lasts: behind a stalled request, after an instant reload, and when it fails it says so", async ({ page }) => {
  const { sub, unread, banner, finished } = await submitted(page, "Ialertx");
  await page.goto(`/s/${sub}/contacts`);

  // The server is out of reach: the alert comes back with a message instead of quietly returning on the next page.
  await page.route("**/api/alerts/**", (r) => r.abort());
  await banner.getByRole("button", { name: "Dismiss" }).click();
  await expect(banner).toContainText("couldn't be dismissed");
  await page.unroute("**/api/alerts/**");

  // A server action that never answers holds up every later one, but not the dismissal.
  let held = 0;
  await page.route("**/*", (r) => (r.request().method() === "POST" && r.request().headers()["next-action"] ? void held++ : r.continue()));
  await page.locator("button[aria-haspopup]").first().click(); // the account switcher loads its list with one
  await expect.poll(() => held).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await banner.getByRole("button", { name: "Dismiss" }).click();
  await expect(banner).toBeHidden();
  await expect.poll(unread).toEqual(["onboarding_complete"]);
  await page.unroute("**/*");

  // Reloaded before the server heard of it: sent again by the next page.
  await page.route("**/api/alerts/**", () => undefined);
  await finished.getByRole("button", { name: "Dismiss" }).click();
  await page.unroute("**/api/alerts/**");
  await page.reload();
  await expect(finished).toBeHidden();
  await expect.poll(unread).toEqual([]);
  await page.goto(`/s/${sub}/opportunities`);
  await expect(page.getByRole("alert").filter({ hasText: "onboarding" })).toHaveCount(0);
});

test("seeing the responses clears the onboarding alerts: the banner's link, and the Onboarding tab by itself", async ({ page }) => {
  const a = await submitted(page, "Ialertl");
  await page.goto(`/s/${a.sub}/contacts`);
  // Hovering fetches the page ahead; that isn't opening it.
  await a.banner.getByRole("link", { name: "See their responses" }).hover();
  await page.waitForTimeout(1000);
  expect(await a.unread()).toEqual(["intake_submitted", "onboarding_complete"]);
  await a.banner.getByRole("link", { name: "See their responses" }).click();
  await expect(a.banner).toBeHidden();
  await expect(page).toHaveURL(/view=responses/);
  await expect(a.finished).toBeHidden();
  await expect.poll(a.unread).toEqual([]);
  await page.goto(`/s/${a.sub}/contacts`);
  await expect(page.getByRole("alert").filter({ hasText: "onboarding" })).toHaveCount(0);

  // Without the banner: the Onboarding tab as the menu opens it.
  await db`update team_notifications set read_at = null where sub_account_id = ${a.sub}`;
  await page.goto(`/s/${a.sub}/dashboard/onboarding`);
  await expect.poll(a.unread).toEqual([]);
  await expect(page.getByRole("alert").filter({ hasText: "onboarding" })).toHaveCount(0);
});
