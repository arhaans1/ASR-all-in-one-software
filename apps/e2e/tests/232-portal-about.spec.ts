import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, unique } from "./helpers";

// The portal's About page (docs/COURSES.md "About page"): off by default; once the team turns it on, signed-out visitors
// see the description, member count and published courses, join the open main community with name and email, and the
// sign-in link they get by email opens the portal. Visits and joins are counted for the team.
test("about page: a signed-out visitor sees it and joins an open community with name and email", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "PortalAbout");

  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Wheel throwing");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;

  // Off: the visitor sees only the sign-in form.
  await page.goto(`/s/${subAccountId}/learning/community`);
  const [main] = await db<{ id: string }[]>`select id from communities where sub_account_id = ${subAccountId} and kind = 'general'`;
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(`/learn/${subAccountId}`);
  await expect(visitor.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  await expect(visitor.getByTestId("portal-about")).toHaveCount(0);

  // The team turns it on and opens joining.
  await page.goto(`/s/${subAccountId}/learning/community/${main!.id}?tab=settings`);
  const card = page.getByTestId("about-settings");
  await card.getByLabel("Show the About page to signed-out visitors").check();
  await card.getByLabel(/About text/).fill("Pottery for beginners, every Saturday.");
  await card.getByRole("button", { name: "Save About page" }).click();
  await eventually(async () => (await db`select 1 from portal_settings where sub_account_id = ${subAccountId} and about_page`).length > 0, "About page saved");
  await page.getByLabel("Who can join").selectOption("open");
  await page.getByRole("button", { name: "Save joining" }).click();
  await eventually(async () => (await db`select 1 from communities where id = ${main!.id} and join_mode = 'open'`).length > 0, "joining saved");

  // The visitor sees the About page and joins.
  await visitor.reload();
  await expect(visitor.getByTestId("about-text")).toHaveText("Pottery for beginners, every Saturday.");
  await expect(visitor.getByTestId("about-members")).toContainText("0 members");
  await expect(visitor.locator(`[data-about-course="Wheel throwing"]`)).toContainText(/\d+ lessons?/);
  const email = `${unique("meera")}@gmail.com`;
  const join = visitor.getByTestId("about-join");
  const before = (await sentTo("ses")).length;
  await join.getByLabel("First name").fill("Meera");
  await join.getByLabel("Last name").fill("Iyer");
  await join.getByLabel("Email").fill(email);
  await join.getByRole("button", { name: "Join" }).click();
  await expect(visitor.getByText(/You're in\. We've emailed you a sign-in link/)).toBeVisible();

  const link = await eventually(async () => {
    for (const m of (await sentTo("ses")).slice(before).map((r) => JSON.stringify(r.body).replace(/\\\//g, "/"))) {
      const found = new RegExp(`https?:[^"\\s]*?/learn/${subAccountId}/access/[A-Za-z0-9._~-]+`).exec(m);
      if (found && m.includes(email)) return found[0];
    }
    return null;
  }, "the sign-in email");
  await visitor.goto(new URL(link).pathname);
  await visitor.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await expect(visitor.getByTestId("portal-about")).toHaveCount(0);

  // The contact and membership are there, and the team sees the counts.
  const [member] = await db<{ source: string; status: string }[]>`
    select m.source, m.status from community_members m join contacts c on c.id = m.contact_id
    where m.community_id = ${main!.id} and c.email = ${email}`;
  expect(member).toEqual({ source: "join", status: "active" });
  await page.reload();
  await expect(page.getByTestId("about-settings")).toContainText(/\d+ visits?, 1 join, 0 requests/);
});
