import { expect, test, type Page } from "@playwright/test";
import { newWorkspace } from "./helpers";

async function createPage(page: Page, subAccountId: string, name: string, slug: string) {
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill(name);
  await dialog.getByLabel("Web address").fill(slug);
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
}

async function publish(page: Page) {
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("Your page is live.")).toBeVisible();
}

async function openSeo(page: Page) {
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Page details & SEO" }).click();
  return page.getByRole("dialog", { name: "Page details" });
}

test("site SEO: share image and hide from search engines per page; a domain's 404 page and favicon", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "SiteSeo");

  // A share image (og:image) for the landing page.
  await createPage(page, subAccountId, "Landing", "landing");
  let seo = await openSeo(page);
  await seo.getByLabel("Share image").fill("https://cdn.example.com/share.png");
  await page.keyboard.press("Escape");
  await publish(page);

  // A thank-you page hidden from search engines.
  await createPage(page, subAccountId, "Thanks", "thanks");
  seo = await openSeo(page);
  await seo.getByLabel("Hide from search engines (left out of the sitemap too)").check();
  await page.keyboard.press("Escape");
  await publish(page);

  await createPage(page, subAccountId, "Oops", "oops");
  await publish(page);

  let html = await (await page.request.get(`/p/${subAccountId}/landing`)).text();
  expect(html).toContain('<meta property="og:image" content="https://cdn.example.com/share.png"');
  expect(html).toContain('<meta name="twitter:card" content="summary_large_image"');
  expect(html).not.toContain('name="robots"');
  html = await (await page.request.get(`/p/${subAccountId}/thanks`)).text();
  expect(html).toContain('<meta name="robots" content="noindex, follow"');

  // The domain: Oops as its 404 page, and a favicon.
  const host = "www.site-seo-e2e.example.com";
  await page.goto(`/s/${subAccountId}/pages/domains`);
  await page.getByRole("button", { name: "Add domain" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Domain").fill(host);
  await dialog.getByLabel("Home page").selectOption({ label: "Landing (/landing · unused)" });
  await dialog.getByRole("button", { name: "Add domain" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("link", { name: `Redirects and SEO for ${host}` }).click();

  await page.getByLabel("404 page").selectOption({ label: "Oops (/oops · unused)" });
  await page.getByLabel("Favicon").fill("ftp://cdn.example.com/icon.png");
  await page.getByRole("button", { name: "Save site settings" }).click();
  await expect(page.getByText("Use an https:// image link for the favicon.")).toBeVisible();
  await page.getByLabel("Favicon").fill("https://cdn.example.com/icon.png");
  await page.getByRole("button", { name: "Save site settings" }).click();
  await expect(page.getByText("Site settings saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("404 page")).toHaveValue(/[0-9a-f-]{36}/);
  await expect(page.getByLabel("Favicon")).toHaveValue("https://cdn.example.com/icon.png");

  const visit = (path: string) => page.request.get(path, { headers: { "x-forwarded-host": host }, maxRedirects: 0 });
  // A missing address shows the Oops page, still answering 404 and kept out of search results. (Next streams a
  // notFound() page after the first HTML, so it's checked in a browser on the domain.)
  const visitor = await page.context().browser()!.newContext({ baseURL: test.info().project.use.baseURL, extraHTTPHeaders: { "x-forwarded-host": host } });
  const tab = await visitor.newPage();
  await expect(async () => {
    const res = await tab.goto("/no-such-page");
    expect(res!.status()).toBe(404);
    await expect(tab.getByRole("heading", { name: "Your headline" })).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 40_000 });
  await expect(tab).toHaveTitle(/Oops/);
  await expect(tab.locator('meta[name="robots"][content="noindex"]').first()).toBeAttached();
  await visitor.close();
  // Published pages show the domain's favicon.
  const home = await visit("/");
  expect(home.status()).toBe(200);
  expect(await home.text()).toContain('<link rel="icon" href="/site-icon"');
  const icon = await visit("/site-icon");
  expect(icon.status()).toBe(302);
  expect(icon.headers().location).toBe("https://cdn.example.com/icon.png");
  // The hidden page is left out of the sitemap.
  const sitemap = await (await visit("/sitemap.xml")).text();
  expect(sitemap).toContain(`<loc>https://${host}/</loc>`);
  expect(sitemap).toContain(`<loc>https://${host}/oops</loc>`);
  expect(sitemap).not.toContain("/thanks</loc>");
  // On the app's own address there's no domain icon.
  expect((await page.request.get("/site-files/icon", { maxRedirects: 0 })).status()).not.toBe(302);
});
