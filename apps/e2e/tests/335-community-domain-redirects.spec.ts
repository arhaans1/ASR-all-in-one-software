import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

const DEEP = "/communities/groups/private-unwind-learning/home";

// Old links on a community's own domain (docs/FUNNELS.md "Sitemap, robots.txt and redirects").
test("a community domain's redirects: deep old addresses go on, the portal's own pages stay", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "OldLinks");
  const host = `${unique("community")}.e2e-portal.test`;
  await db`insert into domains (agency_id, sub_account_id, hostname, status, purpose)
    select agency_id, id, ${host}, 'active', 'portal' from sub_accounts where id = ${subAccountId}`;

  await page.goto(`/s/${subAccountId}/pages/domains`);
  await page.getByRole("link", { name: `Redirects for ${host}` }).click();
  await expect(page.getByRole("heading", { level: 1, name: host })).toBeVisible();
  // Only redirects: a portal's domain has no sitemap, robots.txt or 404 page of its own.
  await expect(page.getByText("No redirects yet.")).toBeVisible();
  await expect(page.getByLabel("Your robots.txt")).toHaveCount(0);

  const table = page.getByRole("table", { name: `Redirects on ${host}` });
  const add = async (from: string, to: string, temporary = false) => {
    await page.getByLabel("From address").fill(from);
    await page.getByLabel("Send visitors to").fill(to);
    if (temporary) await page.getByLabel("Temporary (302): search engines keep the old address").check();
    await page.getByRole("button", { name: "Add redirect" }).click();
    await expect(page.getByLabel("From address")).toHaveValue("");
  };
  await add(`https://${host}${DEEP}/`, "/", true);
  await expect(table.getByRole("row").filter({ hasText: DEEP })).toContainText("Temporary (302)");
  await add("/courses/library-v2", "https://shop.example.org/courses");
  await expect(table.getByRole("row").filter({ hasText: "/courses/library-v2" })).toContainText("Permanent (301)");
  await add("/calendar", "/groups");
  await expect(table.getByRole("row").filter({ hasText: "/calendar" })).toContainText("A page is live here");

  const visit = (path: string, maxRedirects = 0) => page.request.get(path, { headers: { "x-forwarded-host": host }, maxRedirects });
  let r = await visit(`${DEEP}?utm_source=email`);
  expect(r.status()).toBe(302);
  expect(new URL(r.headers().location!, "http://x.test")).toMatchObject({ pathname: "/", search: "?utm_source=email" });
  // A trailing slash first gets Next.js's own 308 to the address without it, then the same redirect.
  r = await visit(`${DEEP}/`);
  expect([302, 308]).toContain(r.status());
  if (r.status() === 308) expect((await visit(new URL(r.headers().location!, "http://x.test").pathname)).status()).toBe(302);
  r = await visit("/Courses/Library-V2");
  expect(r.status()).toBe(301);
  expect(r.headers().location).toBe("https://shop.example.org/courses");

  // Nothing saved: the portal answers, as before; its own pages win over a redirect.
  expect((await visit("/communities/groups/another/home")).headers().location ?? "").not.toContain("shop.example.org");
  expect((await visit("/calendar")).headers().location ?? "").not.toMatch(/\/groups$/);
});
