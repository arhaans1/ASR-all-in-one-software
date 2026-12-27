import { expect, test } from "@playwright/test";
import { db, newWorkspace, signUp, unique, uniquePhone } from "./helpers";

// One "Courses & Community" area (docs/COURSES.md "Courses & Community area"): one sidebar item, tabs that follow the
// two modules, old addresses that redirect, and Members & access with adding people and bulk actions.
test("Courses & Community: one menu item, old links redirect, Members & access", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Learning");
  const base = `/s/${subAccountId}/learning`;

  // Old addresses open the new pages (the query string is kept).
  await page.goto(`/s/${subAccountId}/courses?x=1`);
  await page.waitForURL(new RegExp(`${base}/courses\\?x=1$`));
  await page.goto(`/s/${subAccountId}/community`);
  await page.waitForURL(new RegExp(`${base}/community$`));

  // One sidebar item, lit on every tab.
  const nav = page.getByRole("navigation").filter({ has: page.getByRole("link", { name: "Courses & Community" }) }).first();
  await expect(nav.getByRole("link", { name: "Courses & Community" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Courses", exact: true })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "Community", exact: true })).toHaveCount(0);
  const tabs = page.getByRole("navigation", { name: "Courses & Community" });
  await expect(tabs.getByRole("link")).toHaveText(["Overview", "Courses", "Community", "Members & access", "Communities", "Reports & tags", "Analytics", "Engagement", "Rewards & locks", "Journey", "Branding", "Design", "Domain", "Settings"]);

  // A course and a published group to give.
  await tabs.getByRole("link", { name: "Courses" }).click();
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Yoga basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  // The course editor keeps its own header, without the area's tabs.
  await expect(page.getByRole("navigation", { name: "Courses & Community" })).toHaveCount(0);

  // Overview: counts and the set-up list.
  await page.goto(base);
  await expect(page.getByTestId("learning-overview")).toBeVisible();
  await expect(page.getByTestId("build-checklist")).toContainText("Publish your first course");
  await expect(page.getByLabel("Member portal link")).toHaveValue(new RegExp(`/learn/${subAccountId}$`));

  // Members & access: add two people by pasting, with the course and no email.
  await tabs.getByRole("link", { name: "Members & access" }).click();
  await page.waitForURL(new RegExp(`${base}/members`));
  const u = unique("lm");
  await page.getByRole("button", { name: "Add people" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Email addresses").fill(`Asha Rao, asha.${u}@example.com\nravi.${u}@example.com\nhello world`);
  await add.getByLabel("Give the course").selectOption({ label: "Yoga basics (draft)" });
  await add.getByLabel("Email each of them a sign-in link").uncheck();
  await add.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText(/Added 2 people \(2 new contacts\)\. 1 line without an email address was skipped\. No email was sent\./)).toBeVisible();
  const table = page.getByTestId("portal-members");
  await expect(table.getByRole("link", { name: "Asha Rao" })).toBeVisible();
  await expect(table.locator(`[data-member="ravi.${u}@example.com"]`)).toContainText("Yoga basics");

  // Filters: search narrows the list.
  await page.getByLabel("Search").fill("asha");
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(table.getByRole("link", { name: "Asha Rao" })).toBeVisible();
  await expect(table.locator(`[data-member="ravi.${u}@example.com"]`)).toHaveCount(0);
  await page.getByRole("link", { name: "Clear" }).click();

  // Bulk: add both to the main community.
  await expect(table.locator(`[data-member="ravi.${u}@example.com"]`)).toBeVisible();
  await page.getByLabel("Select everyone shown").check();
  await page.getByLabel("Bulk action").selectOption("group");
  await page.getByLabel("Group to add them to").selectOption({ index: 1 });
  await page.getByTestId("bulk-bar").getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText(/Added to the group: \d+ people\./)).toBeVisible();
  await expect(table.locator(`[data-member="asha.${u}@example.com"]`)).toContainText("Community");

  // Bulk remove and block one of them: they move to Blocked.
  await page.getByLabel("Select Asha Rao").check();
  await page.getByLabel("Bulk action").selectOption("block");
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("bulk-bar").getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText(/1 person: Removed from 1 course and \d+ communit(y|ies)\. Blocked from rejoining\./)).toBeVisible();
  await expect(page.getByTestId("blocked-members").getByRole("link", { name: "Asha Rao" })).toBeVisible();

  // Someone with only Community: no Courses tab, no Settings.
  const email = `${unique("cm")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext();
  const them = await ctx.newPage();
  await signUp(them, "Kavya Iyer", email);
  await them.goto(new URL((await linkIn())!).pathname);
  await them.getByRole("button", { name: "Accept invitation" }).click();
  await them.waitForURL(new RegExp(`/s/${subAccountId}`));
  await db`update sub_account_members set modules = '{community}' where sub_account_id = ${subAccountId} and user_id = (select id from profiles where email = ${email})`;
  await them.goto(base);
  const theirTabs = them.getByRole("navigation", { name: "Courses & Community" });
  await expect(theirTabs.getByRole("link")).toHaveText(["Overview", "Community", "Members & access", "Communities", "Reports & tags", "Analytics", "Engagement", "Rewards & locks", "Journey"]);
  await them.goto(`/s/${subAccountId}/courses`);
  await expect(them.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await ctx.close();
});
