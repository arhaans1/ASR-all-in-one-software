import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

const mark = (name: string) => `<script>(window.__marks = window.__marks || []).push(${JSON.stringify(name)})</script>`;

test("tracking code: site, funnel and page code run in that order on the client's own domain, page code once published; never on the app's address; read-only without the permission", async ({ page, browser, baseURL }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Tracking");
  // Head / body code needs no switching on: every role has the permission by default.

  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: /Lead magnet/ }).click();
  await page.getByLabel("Funnel name").fill("Free guide");
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/);
  const funnelUrl = page.url().replace(/\?.*$/, "");
  await page.getByRole("button", { name: "Publish funnel" }).click();
  await page.getByRole("button", { name: "Publish anyway" }).click();
  await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();
  const optinPath = new URL((await page.getByRole("link", { name: /Open the page/ }).first().getAttribute("href"))!, baseURL).pathname;
  const slug = optinPath.split("/").pop()!;
  const pageId = (await db<{ id: string }[]>`select id from pages where sub_account_id = ${subAccountId} and slug = ${slug}`)[0]!.id;

  // Every page.
  await page.goto(`/s/${subAccountId}/pages/tracking`);
  await page.getByLabel("Head code").fill(mark("site-head"));
  await page.getByLabel("Body code").fill(mark("site-body"));
  await page.getByRole("button", { name: "Save tracking" }).click();
  await expect(page.getByText("Site tracking saved.")).toBeVisible();

  // The funnel's own, on its Tracking tab.
  await page.goto(`${funnelUrl}?tab=tracking`);
  await page.getByLabel("Head code").fill(mark("funnel-head"));
  await page.getByLabel("Body code").fill(mark("funnel-body"));
  await page.getByRole("button", { name: "Save tracking" }).click();
  await expect(page.getByText("Funnel tracking saved.")).toBeVisible();

  // The page's own: saved now, live once the page is published again.
  await page.goto(`/s/${subAccountId}/pages/${pageId}/tracking`);
  await page.getByLabel("Head code").fill(mark("page-head"));
  await page.getByLabel("Body code").fill(mark("page-body"));
  await page.getByRole("button", { name: "Save code" }).click();
  await expect(page.getByText("Page code saved. Publish the page to put it live.")).toBeVisible();

  // The client's own domain.
  const domain = `${unique("guide")}.smiletrack.in`;
  await page.goto(`/s/${subAccountId}/pages/domains`);
  await page.getByRole("button", { name: "Add domain" }).first().click();
  await page.getByRole("dialog").getByLabel("Domain").fill(domain);
  await page.getByRole("dialog").getByRole("button", { name: "Add domain" }).click();
  await expect(page.getByText(`${domain} added. Now add the DNS record shown.`)).toBeVisible();

  const marksOn = async (host: string | null) => {
    const ctx = await browser.newContext(host ? { extraHTTPHeaders: { "x-forwarded-host": host } } : {});
    const visitor = await ctx.newPage();
    await visitor.goto(host ? `/${slug}` : optinPath);
    await expect(visitor.getByRole("button", { name: "Get it free" }).first()).toBeVisible();
    const marks = await visitor.evaluate(() => (window as unknown as { __marks?: string[] }).__marks ?? []);
    await ctx.close();
    return marks;
  };
  await expect.poll(() => marksOn(domain)).toEqual(["site-head", "funnel-head", "site-body", "funnel-body"]);
  // On the app's own address (where people are signed in) no custom code runs.
  expect(await marksOn(null)).toEqual([]);

  // Published again: the page's code follows the site's and the funnel's.
  // The editor shows the live page is behind.
  await page.goto(`/s/${subAccountId}/pages/${pageId}`);
  await page.getByRole("button", { name: "Update live page" }).click();
  await expect(page.getByText("Your page is live.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();
  await expect.poll(() => marksOn(domain)).toEqual(["site-head", "funnel-head", "page-head", "site-body", "funnel-body", "page-body"]);

  // With the permission turned off (a custom role without it) the code can be read but not changed.
  const [role] = await db<{ id: string }[]>`insert into roles (level, agency_id, name, is_system, cloned_from, rank) select 'agency', ${agencyId}, 'No page code', false, id, rank from roles where key = 'agency_owner' returning id`;
  await db`insert into role_permissions (role_id, permission_key) select ${role!.id}, rp.permission_key from role_permissions rp join roles r on r.id = rp.role_id where r.key = 'agency_owner' and rp.permission_key <> 'funnels.custom_code'`;
  await db`update memberships set role_id = ${role!.id} where agency_id = ${agencyId} and sub_account_id is null`;
  await page.goto(`/s/${subAccountId}/pages/tracking`);
  await expect(page.getByLabel("Head code")).toHaveValue(mark("site-head"));
  await expect(page.getByLabel("Head code")).toHaveAttribute("readonly", "");
  await expect(page.getByText('Adding or changing code needs the "Custom code on pages (head/body scripts)" permission.', { exact: false })).toBeVisible();
});
