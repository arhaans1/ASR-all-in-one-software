import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// Communities in the CRM (docs/MULTI-PORTAL.md "In the CRM"): add one, work on it (its courses, address and branding
// are its own), move a course between them, rename and archive it. The first community can't be archived.
test("communities in Courses & Community: add, switch, scoped tabs, move a course, archive", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "CrmCommunities");
  const area = `/s/${subAccountId}/learning`;

  // A course in the first community.
  await page.goto(`${area}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Main basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const mainCourse = page.url().split("?")[0]!.split("/").pop()!;

  // The Communities tab: only the first one, which can't be archived.
  await page.goto(`${area}/communities`);
  await expect(page.getByTestId(`community-${subAccountId}`)).toContainText("First");
  await expect(page.getByTestId(`community-${subAccountId}`).getByRole("button", { name: "Archive" })).toHaveCount(0);
  await expect(page.getByTestId(`community-${subAccountId}`)).toContainText("Your first community can't be archived.");

  // Add VIP: the area switches to it.
  await page.getByRole("button", { name: "New community" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill("VIP");
  await page.getByRole("dialog").getByRole("button", { name: "Create community" }).click();
  await expect(page.getByText("VIP added. You're working on it now")).toBeVisible();
  const vip = (await db<{ id: string }[]>`select id from portals where sub_account_id = ${subAccountId} and name = 'VIP'`)[0]!.id;
  await expect(page.getByTestId(`community-${vip}`)).toContainText("Working on");
  const switcher = page.getByLabel("Community you're working on");
  await expect(switcher).toHaveValue(vip);

  // Its main community is called after it, and the Members group filter says so.
  await page.goto(`${area}/community`);
  await expect(page.getByText("VIP · everyone with access")).toBeVisible();
  await page.goto(`${area}/members`);
  await expect(page.locator("#group option", { hasText: "VIP (everyone with access)" })).toHaveCount(1);
  await expect(page.locator("#group option", { hasText: "main community" })).toHaveCount(0);

  // Its Courses tab is empty; a new course goes in VIP.
  await page.goto(`${area}/courses`);
  await expect(page.getByText("Main basics")).toHaveCount(0);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("VIP masterclass");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const vipCourse = page.url().split("?")[0]!.split("/").pop()!;
  expect((await db<{ portal_id: string }[]>`select portal_id from courses where id = ${vipCourse}`)[0]!.portal_id).toBe(vip);

  // Its own address name and branding name.
  const name = unique("vip").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 32).replace(/-+$/, "");
  await page.goto(`${area}/domain`);
  await expect(page.getByLabel("Member portal link")).toHaveValue(new RegExp(`/learn/${vip}$`));
  await page.getByLabel(/Address name/).fill(name);
  await page.getByRole("button", { name: "Use this address" }).click();
  await expect(page.getByLabel("Member portal link")).toHaveValue(new RegExp(`/learn/${name}$`));
  expect((await db<{ portal_id: string }[]>`select portal_id from portal_settings where slug = ${name}`)[0]!.portal_id).toBe(vip);

  // Back to the first community with the switcher: its own course, not VIP's.
  await page.goto(`${area}/courses`);
  await page.getByLabel("Community you're working on").selectOption(subAccountId);
  await expect(page.getByText("Main basics")).toBeVisible();
  await expect(page.getByText("VIP masterclass")).toHaveCount(0);

  // Move the main course to VIP from its Settings: the area follows it.
  await page.goto(`${area}/courses/${mainCourse}?tab=settings`);
  await page.getByLabel("Community", { exact: true }).selectOption(vip);
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Move" }).click();
  await expect(page.getByText("Moved. Its group and students are in that community now.")).toBeVisible();
  expect((await db<{ portal_id: string }[]>`select portal_id from courses where id = ${mainCourse}`)[0]!.portal_id).toBe(vip);
  expect((await db<{ portal_id: string }[]>`select portal_id from communities where course_id = ${mainCourse}`)[0]!.portal_id).toBe(vip);
  await page.goto(`${area}/courses`);
  await expect(page.getByText("Main basics")).toBeVisible();
  await expect(page.getByText("VIP masterclass")).toBeVisible();

  // Rename, then archive: its address stops opening; the area goes back to the first community.
  await page.goto(`${area}/communities`);
  const row = page.getByTestId(`community-${vip}`);
  await row.getByRole("button", { name: "Rename" }).click();
  await page.getByRole("dialog").getByLabel("Name").fill("VIP Club");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(row).toContainText("VIP Club");
  page.once("dialog", (d) => void d.accept());
  await row.getByRole("button", { name: "Archive" }).click();
  await expect(row).toContainText("Archived");
  await expect(page.getByTestId(`community-${subAccountId}`)).toContainText("Working on");
  expect((await page.request.get(`/learn/${name}`, { maxRedirects: 0 })).status()).toBe(404);
  // "Open member portal" for the archived one: a friendly page on the Communities tab, not an error.
  const opened = await page.request.get(`/s/${subAccountId}/open-portal?portal=${vip}`, { maxRedirects: 0 });
  expect(opened.status()).toBe(307);
  await page.goto(`/s/${subAccountId}/open-portal?portal=${vip}`);
  await page.waitForURL(new RegExp(`/learning/communities\\?archived=${vip}$`));
  const notice = page.getByTestId("community-archived-notice");
  await expect(notice).toContainText("This community is archived");
  await expect(notice).toContainText("VIP Club's member portal doesn't open while it's archived");
  await expect(notice.getByRole("link", { name: /^Open / })).toHaveAttribute("href", `/s/${subAccountId}/open-portal`);
  // A community that doesn't exist is still "not found".
  expect((await page.request.get(`/s/${subAccountId}/open-portal?portal=00000000-0000-4000-8000-000000000000`, { maxRedirects: 0 })).status()).toBe(403);
  const row2 = page.getByTestId(`community-${vip}`);
  await row2.getByRole("button", { name: "Restore" }).click();
  await expect(page.getByTestId("community-archived-notice")).toHaveCount(0);
  await expect(row2).not.toContainText("Archived");
});
