import { expect, test } from "@playwright/test";
import { db, inviteTeammate, newWorkspace } from "./helpers";

// The team in the portal is themselves (docs/COURSES.md "Team in the portal", 1160): their account menu shows their
// own login's name and email even after their CRM contact changed, another login on the same browser gets its own
// portal rather than the last person's, and the Courses & Community overview counts the people on the Members tab.
test("Portal: the team member's own identity; a new login on the same browser; the overview counts the Members tab", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { subAccountId, email } = await newWorkspace(page, "Ident");
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Identity course");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  await db`update courses set status = 'published' where sub_account_id = ${subAccountId}`;

  // The owner opens the portal as themselves.
  await page.goto(`/s/${subAccountId}/open-portal`);
  await page.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();

  // Their CRM contact changes (a form they filled in, someone on the team editing it): the portal still shows them.
  const [contact] = await db<{ id: string }[]>`select id from contacts where sub_account_id = ${subAccountId} and team_user_id is not null`;
  await db`update contacts set first_name = 'Google', last_name = 'Demo', email = 'someone.else@example.com' where id = ${contact!.id}`;
  await page.goto(`/learn/${subAccountId}`);
  await page.getByRole("button", { name: "Account menu" }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toContainText("Ident Owner");
  await expect(menu).toContainText(new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
  await expect(menu).not.toContainText("Google");
  await expect(menu).not.toContainText("someone.else@example.com");
  await page.keyboard.press("Escape");
  await page.goto(`/learn/${subAccountId}/members`);
  const mine = page.locator("li[data-member]").filter({ hasText: "(you)" });
  await expect(mine).toContainText("Ident O");
  await expect(mine).not.toContainText("Google");

  // The overview counts the same people as the portal's Members tab (here, the owner's own portal profile).
  await page.goto(`/s/${subAccountId}/learning`);
  await expect(page.getByRole("link", { name: /^Members 1 incl\. 1 team$/ })).toBeVisible();
  await expect(page.getByTestId("build-checklist").getByRole("link", { name: "Done Add your first member" })).toBeVisible();

  // Someone else signs in to the app on this browser: the portal is theirs, not the owner's session from before.
  await inviteTeammate(page, browser, subAccountId, "Priya Team");
  const [priya] = await db<{ email: string }[]>`select email from profiles where full_name = 'Priya Team' order by created_at desc limit 1`;
  await page.goto(`/s/${subAccountId}`);
  await page.getByRole("button", { name: /Ident Owner/ }).first().click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.waitForURL(/\/login/);
  await page.getByRole("link", { name: "Use your password instead" }).click();
  await page.getByLabel("Password").waitFor();
  await page.getByLabel("Email").fill(priya!.email);
  await page.getByLabel("Password").fill("e2e-password-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  // Without Courses or Community she has no portal profile: the owner's old session doesn't let her in as the owner.
  await page.goto(`/learn/${subAccountId}`);
  await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Account menu" })).toHaveCount(0);
  // With them, the portal opens as her.
  await db`update sub_account_members set modules = '{courses,community}' where sub_account_id = ${subAccountId} and user_id = (select id from profiles where email = ${priya!.email})`;
  await page.goto(`/learn/${subAccountId}`);
  await page.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await page.getByRole("button", { name: "Account menu" }).click();
  await expect(page.getByRole("menu")).toContainText("Priya Team");
  await expect(page.getByRole("menu")).toContainText(priya!.email);
  await expect(page.getByRole("menu")).not.toContainText("Ident Owner");
  await page.keyboard.press("Escape");
  await page.goto(`/learn/${subAccountId}/members`);
  await expect(page.locator("li[data-member]").filter({ hasText: "(you)" })).toContainText("Priya T");
  await expect(page.locator("li[data-member]").filter({ hasText: "Ident O" })).not.toContainText("(you)");

  // Both now count, with the same number on the overview as on the Members tab.
  await page.goto(`/s/${subAccountId}/learning`);
  await expect(page.getByRole("link", { name: /^Members 2 incl\. 2 team$/ })).toBeVisible();
});
