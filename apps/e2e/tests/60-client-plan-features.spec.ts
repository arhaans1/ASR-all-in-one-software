import { expect, test } from "@playwright/test";
import { db, newWorkspace, signUp, unique, uniquePhone } from "./helpers";

test("client plans: a plan hides one feature and locks another, the client asks for an upgrade, the agency sees it and switches it on for that account; a plan in use can't be deleted", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Tiers");

  // A client teammate.
  const email = `${unique("meena")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  for (const m of ["Courses", "Reputation"]) await inv.getByRole("checkbox", { name: m, exact: true }).check();
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext();
  const client = await ctx.newPage();
  await signUp(client, "Meena Iyer", email);
  await client.goto(new URL((await linkIn())!).pathname);
  await client.getByRole("button", { name: "Accept invitation" }).click();
  await client.waitForURL(new RegExp(`/s/${subAccountId}`));
  const nav = client.getByRole("navigation");
  await expect(nav.getByRole("link", { name: "Courses & Community", exact: true })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Reputation", exact: true })).toBeVisible();

  // A "Basic" plan without courses (hidden) and with reviews locked, given to the account.
  await page.goto(`/agency/${agencyId}/features`);
  await page.getByRole("button", { name: "New plan" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Basic");
  await dialog.getByLabel("Price (₹)").fill("999");
  await dialog.getByRole("button", { name: "Create plan" }).click();
  await expect(page.getByText("Plan created.")).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /Basic/ })).toContainText("₹999 / month · 0 accounts");
  await page.getByLabel("Courses (memberships) in Basic").selectOption("hidden");
  await expect(page.getByLabel("Courses (memberships) in Basic")).toBeEnabled();
  await page.getByLabel("Reputation (reviews) in Basic").selectOption("locked");
  await expect(page.getByLabel("Reputation (reviews) in Basic")).toBeEnabled();
  await page.getByLabel("Plan for Tiers Clinic").selectOption({ label: "Basic" });
  await expect(page.getByText("Plan saved.")).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /Basic/ })).toContainText("1 accounts");

  // The client: courses are gone (menu and page); reviews are listed as locked and open an upgrade page.
  await client.goto(`/s/${subAccountId}`);
  await expect(nav.getByRole("link", { name: "Courses & Community", exact: true })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "Reputation", exact: true })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "Reputation (locked)" })).toBeVisible();
  await client.goto(`/s/${subAccountId}/courses`);
  await expect(client.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await client.goto(`/s/${subAccountId}/reputation`);
  await client.waitForURL(/\/upgrade\?feature=reputation/);
  await expect(client.getByRole("heading", { name: "Reputation (reviews)" })).toBeVisible();
  await client.getByRole("button", { name: "Request upgrade" }).click();
  await expect(client.getByText(/Requested\. .* will see it on their dashboard\./)).toBeVisible();
  await client.reload();
  await expect(client.getByText(/Requested\./)).toBeVisible(); // remembered, not asked twice
  expect(await db`select 1 from upgrade_requests where sub_account_id = ${subAccountId} and resolved_at is null`).toHaveLength(1);

  // The agency sees the request on its dashboard, with a way to the plan settings.
  await page.goto(`/agency/${agencyId}`);
  const request = page.getByRole("listitem").filter({ hasText: "Tiers Clinic asked for Reputation (reviews)" });
  await expect(request.getByText("Meena Iyer", { exact: false })).toBeVisible();
  await request.getByRole("link", { name: "Plans & features" }).click();
  await page.waitForURL(new RegExp(`/agency/${agencyId}/features`));

  // Switch reviews on for this account only (the plan stays as it is).
  await page.getByRole("button", { name: "Features" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByLabel("Reputation (reviews)", { exact: true })).toContainText("Plan (Locked)");
  await sheet.getByLabel("Reputation (reviews)", { exact: true }).selectOption("enabled");
  await expect(sheet.getByLabel("Reputation (reviews)", { exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Features (1)" })).toBeVisible();
  await expect(page.getByLabel("Reputation (reviews) in Basic")).toHaveValue("locked");
  await client.goto(`/s/${subAccountId}/reputation`);
  await expect(client).toHaveURL(new RegExp(`/s/${subAccountId}/reputation`));
  await expect(nav.getByRole("link", { name: "Reputation", exact: true })).toBeVisible();

  // Done with the request: it leaves the dashboard.
  await page.goto(`/agency/${agencyId}`);
  await request.getByRole("button", { name: "Done" }).click();
  await expect(request).toHaveCount(0);

  // Deleting the plan asks first, and isn't allowed while an account is on it.
  await page.goto(`/agency/${agencyId}/features`);
  let asked = "";
  page.once("dialog", (d) => ((asked = d.message()), d.dismiss()));
  await page.getByRole("button", { name: "Delete" }).click();
  await expect.poll(() => asked).toContain("Delete the plan “Basic”?");
  expect(await db`select 1 from plans where agency_id = ${agencyId} and name = 'Basic'`).toHaveLength(1);
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("Move client accounts off this plan first.")).toBeVisible();
  await page.getByLabel("Plan for Tiers Clinic").selectOption("");
  await expect(page.getByText("Plan saved.").first()).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /Basic/ })).toContainText("0 accounts");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("Plan deleted.")).toBeVisible();
  await expect(page.getByText("No client plans yet.")).toBeVisible();

  // Off the plan: courses are back for the client.
  await client.goto(`/s/${subAccountId}`);
  await expect(nav.getByRole("link", { name: "Courses & Community", exact: true })).toBeVisible();
  await ctx.close();
});
