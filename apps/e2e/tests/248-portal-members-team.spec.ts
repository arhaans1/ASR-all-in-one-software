import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// The portal's Members tab lists the team too, like Skool (docs/COMMUNITY.md "Members tab"): the team's own portal access
// shows with the badge in the portal's word for the team, and the tab's total, the About card and the team's Community
// tab agree. The leaderboard stays students-only.
test("Members tab lists the team with its badge, and every count agrees", async ({ page, context, browser }) => {
  const { subAccountId } = await newWorkspace(page, "MembersTeam");

  // A published course with one student.
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Glaze lab");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;
  const email = `${unique("meera")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Meera Iyer");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The owner opens the member portal: their own Team contact, with the team's access.
  await page.goto(`/s/${subAccountId}/community`);
  const [own] = await Promise.all([context.waitForEvent("page"), page.getByTestId("open-member-portal").click()]);
  await own.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await own.close();
  const [team] = await db<{ id: string }[]>`select id from contacts where sub_account_id = ${subAccountId} and team_user_id is not null`;
  expect(team).toBeDefined();
  // The business calls its team "Coaches" (Branding → "What you call your team"): the badge says "Coach".
  await db`insert into portal_settings (agency_id, sub_account_id, team_alias)
           select agency_id, id, 'Coaches' from sub_accounts where id = ${subAccountId}
           on conflict (sub_account_id) do update set team_alias = 'Coaches'`;

  // The team's Community tab: 1 member and 1 of the team, 2 in all.
  await page.goto(`/s/${subAccountId}/learning/community`);
  await expect(page.getByText("1 member · 1 team").first()).toBeVisible();

  const member = await (await browser.newContext()).newPage();
  await studentSignIn(member, subAccountId, email);

  // The About card counts both.
  await member.goto(`/learn/${subAccountId}`);
  const about = member.getByRole("region", { name: "About this community" });
  await expect(about.locator("dd").first()).toHaveText("2");

  // The Members tab: both, the same total, the owner with the "Owner" pill, the team's chip in its own word ("Coaches")
  // and the student without a pill (1159).
  await member.goto(`/learn/${subAccountId}/members`);
  await expect(member.getByRole("heading", { level: 1 })).toContainText("2");
  await expect(member.locator('[data-chip="all"]')).toContainText("2");
  // The team chip is "Admins" (1161), or the account's own word for its team.
  await expect(member.locator('[data-chip="admins"]')).toHaveText(/Coaches\s*1/);
  const cards = member.locator("li[data-member]");
  await expect(cards).toHaveCount(2);
  const owner = member.locator(`li[data-member="${team!.id}"]`);
  await expect(owner).toHaveAttribute("data-team", "true");
  await expect(owner).toContainText("MembersTeam O");
  await expect(owner.getByText("Owner", { exact: true })).toBeVisible();
  const me = member.locator("li[data-member]").filter({ hasText: "(you)" });
  await expect(me).toContainText("Meera I");
  await expect(me).not.toHaveAttribute("data-team", "true");
  await expect(me.locator("[data-role]")).toHaveCount(0);

  // Searching the tab and the header search find the team too.
  await member.goto(`/learn/${subAccountId}/members?q=membersteam`);
  await expect(member.locator("li[data-member]")).toHaveCount(1);
  await expect(member.locator(`li[data-member="${team!.id}"]`)).toBeVisible();
  await member.goto(`/learn/${subAccountId}/search?q=membersteam`);
  const people = member.getByTestId("search-members");
  await expect(people).toContainText("MembersTeam O");
  await expect(people).toContainText("Coach");

  // The leaderboard stays students-only.
  await member.goto(`/learn/${subAccountId}/leaderboard?p=all`);
  await expect(member.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(member.getByText("MembersTeam O")).toHaveCount(0);
});
