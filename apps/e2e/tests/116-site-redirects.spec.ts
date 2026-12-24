import { expect, test, type Page } from "@playwright/test";
import { newWorkspace } from "./helpers";

async function createPage(page: Page, subAccountId: string, name: string, slug: string, publish: boolean) {
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill(name);
  await dialog.getByLabel("Web address").fill(slug);
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  if (publish) {
    await page.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(page.getByText("Your page is live.")).toBeVisible();
  }
}

test("client domains: redirects (301 / 302, query kept), robots.txt and sitemap.xml", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Redirects");
  await createPage(page, subAccountId, "Smile offers", "smile-offers", true);
  await createPage(page, subAccountId, "Price list", "price-list", true);
  await createPage(page, subAccountId, "Draft promo", "draft-promo", false);

  const host = "go.redirects-e2e.example.com";
  await page.goto(`/s/${subAccountId}/pages/domains`);
  await page.getByRole("button", { name: "Add domain" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Domain").fill(host);
  await dialog.getByLabel("Home page").selectOption({ label: "Smile offers (/smile-offers · unused)" });
  await dialog.getByRole("button", { name: "Add domain" }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole("link", { name: `Redirects and SEO for ${host}` }).click();
  await expect(page.getByRole("heading", { level: 1, name: host })).toBeVisible();
  await expect(page.getByText("No redirects yet.")).toBeVisible();

  // A pasted full link is cut to its address; a bare site name becomes an https link.
  await page.getByLabel("From address").fill(`https://${host}/Old-Prices/?x=1`);
  await page.getByLabel("Send visitors to").fill("/price-list");
  await page.getByRole("button", { name: "Add redirect" }).click();
  await expect(page.getByText("Redirect saved.")).toBeVisible();
  const table = page.getByRole("table", { name: `Redirects on ${host}` });
  const row = (from: string) => table.getByRole("row").filter({ has: page.locator("td:first-child", { hasText: new RegExp(`^${from}(?![a-z0-9/-])`) }) });
  await expect(row("/old-prices")).toContainText("/price-list");
  await expect(row("/old-prices")).toContainText("Permanent (301)");
  // The form clears for the next one.
  await expect(page.getByLabel("From address")).toHaveValue("");

  await page.getByLabel("From address").fill("/sale");
  await page.getByLabel("Send visitors to").fill("shop.example.org/diwali");
  await page.getByLabel("Temporary (302): search engines keep the old address").check();
  await page.getByRole("button", { name: "Add redirect" }).click();
  await expect(row("/sale")).toContainText("https://shop.example.org/diwali");
  await expect(row("/sale")).toContainText("Temporary (302)");

  // A live page at the same address wins; the table says so.
  await page.getByLabel("From address").fill("/price-list");
  await page.getByLabel("Send visitors to").fill("/smile-offers");
  await page.getByRole("button", { name: "Add redirect" }).click();
  await expect(row("/price-list")).toContainText("A page is live here");

  // Refused with a reason.
  await page.getByLabel("From address").fill("/");
  await page.getByLabel("Send visitors to").fill("/price-list");
  await page.getByRole("button", { name: "Add redirect" }).click();
  await expect(page.getByText("The domain's home address can't be redirected; choose its home page instead.")).toBeVisible();
  await page.getByLabel("From address").fill("/loop");
  await page.getByLabel("Send visitors to").fill("/loop");
  await page.getByRole("button", { name: "Add redirect" }).click();
  await expect(page.getByText("A redirect can't point to itself.")).toBeVisible();

  // Visitors on the domain.
  const visit = (path: string) => page.request.get(path, { headers: { "x-forwarded-host": host }, maxRedirects: 0 });
  // (A trailing slash first gets Next.js's own 308 to the address without it.)
  let r = await visit("/OLD-PRICES?utm_source=fb");
  expect(r.status()).toBe(301);
  expect(r.headers().location).toMatch(/\/price-list\?utm_source=fb$/);
  r = await visit("/sale");
  expect(r.status()).toBe(302);
  expect(r.headers().location).toBe("https://shop.example.org/diwali");
  expect((await visit("/price-list")).status()).toBe(200);
  expect((await visit("/nothing-here")).status()).toBe(404);

  // robots.txt: allow all by default, then the domain's own text with the sitemap added.
  r = await visit("/robots.txt");
  expect(r.status()).toBe(200);
  expect(r.headers()["content-type"]).toContain("text/plain");
  expect(await r.text()).toBe(`User-agent: *\nAllow: /\nDisallow: /files/\n\nSitemap: https://${host}/sitemap.xml\n`);
  await page.getByLabel("Your robots.txt").fill("User-agent: *\nDisallow: /thank-you");
  await page.getByRole("button", { name: "Save robots.txt" }).click();
  await expect(page.getByText("robots.txt saved.")).toBeVisible();
  await expect.poll(async () => (await visit("/robots.txt")).text()).toBe(`User-agent: *\nDisallow: /files/\nDisallow: /thank-you\n\nSitemap: https://${host}/sitemap.xml\n`);

  // sitemap.xml: the home page at the root and the other published pages; drafts left out.
  r = await visit("/sitemap.xml");
  expect(r.status()).toBe(200);
  expect(r.headers()["content-type"]).toContain("application/xml");
  const xml = await r.text();
  expect(xml).toContain(`<loc>https://${host}/</loc>`);
  expect(xml).toContain(`<loc>https://${host}/price-list</loc>`);
  expect(xml).not.toContain("smile-offers</loc>");
  expect(xml).not.toContain("draft-promo");
  await expect(page.getByRole("link", { name: `https://${host}/sitemap.xml` })).toBeVisible();

  // Removing a redirect stops it (after the short cache).
  await page.getByRole("button", { name: "Remove the redirect from /sale" }).click();
  await expect(page.getByText("Redirect removed.")).toBeVisible();
  await expect(row("/sale")).toHaveCount(0);
});
