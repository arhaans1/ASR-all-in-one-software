import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, unique } from "./helpers";

// Share links (docs/COURSES.md "Share links"): Overview lists a link and QR code for each published course, live group and
// upcoming event; someone who opens one signed out signs in and lands on that page.
test("share links: copy + QR on Overview, and a signed-out visitor lands on the shared page after signing in", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "ShareLinks");

  // A published course with a student, and an open group with an event tomorrow.
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Pottery basics");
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
  const [sub] = await db<{ agency_id: string }[]>`select agency_id from sub_accounts where id = ${subAccountId}`;
  const [group] = await db<{ id: string }[]>`insert into communities (agency_id, sub_account_id, name, kind, status, join_mode)
    values (${sub!.agency_id}, ${subAccountId}, 'Wheel club', 'group', 'published', 'open') returning id`;
  await db`insert into community_events (agency_id, sub_account_id, community_id, title, starts_at)
    values (${sub!.agency_id}, ${subAccountId}, ${group!.id}, 'Glazing night', now() + interval '1 day')`;

  // Overview → Share links.
  await page.goto(`/s/${subAccountId}/learning`);
  const links = page.getByTestId("share-links");
  await expect(links.locator("[data-share-link=course]")).toContainText("Pottery basics");
  await expect(links.locator("[data-share-link=group]", { hasText: "Wheel club" })).toContainText("Anyone can join");
  await expect(links.locator("[data-share-link=event]")).toContainText("Glazing night");
  await links.getByRole("button", { name: 'QR code for "Course: Pottery basics"' }).click();
  await expect(page.getByRole("dialog").locator("[data-qr-code]")).toBeVisible();
  await expect(page.getByRole("dialog").getByText(new RegExp(`/learn/${subAccountId}/c/${courseId}$`))).toBeVisible();
  await page.keyboard.press("Escape");

  // Signed out, the course link goes to sign-in, and the emailed link lands on the course.
  const ctx = await browser.newContext();
  const visitor = await ctx.newPage();
  await visitor.goto(`/learn/${subAccountId}/c/${courseId}`);
  await visitor.waitForURL((u) => u.pathname === `/learn/${subAccountId}` && u.searchParams.get("next") === `/c/${courseId}`);
  const before = (await sentTo("ses")).length;
  await visitor.getByRole("button", { name: "Send a sign-in link" }).click();
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByRole("button", { name: "Email me a sign-in link" }).click();
  const link = await eventually(async () => {
    for (const m of (await sentTo("ses")).slice(before).map((r) => JSON.stringify(r.body).replace(/\\\//g, "/").replace(/\\u0026/g, "&"))) {
      const found = new RegExp(`https?:[^"\\s]*?/learn/${subAccountId}/access/[A-Za-z0-9._~-]+\\?next=[A-Za-z0-9%._-]+`).exec(m);
      if (found && m.includes(email)) return found[0];
    }
    return null;
  }, "the sign-in email with the course to return to");
  const url = new URL(link);
  await visitor.goto(url.pathname + url.search);
  await visitor.waitForURL((u) => u.pathname === `/learn/${subAccountId}/c/${courseId}`);
  await expect(visitor.getByText("Pottery basics").first()).toBeVisible();
  // A path outside the portal is ignored: home instead.
  await visitor.goto(`/learn/${subAccountId}?next=${encodeURIComponent("//evil.example")}`);
  await expect(visitor).toHaveURL((u) => u.host !== "evil.example" && u.pathname === `/learn/${subAccountId}`);
  await ctx.close();
});
