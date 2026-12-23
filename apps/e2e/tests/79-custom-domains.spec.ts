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

async function addDomain(page: Page, subAccountId: string, domain: string, home?: string) {
  await page.goto(`/s/${subAccountId}/pages/domains`);
  await page.getByRole("button", { name: "Add domain" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Domain").fill(domain);
  if (home) await dialog.getByLabel("Home page").selectOption({ label: home });
  await dialog.getByRole("button", { name: "Add domain" }).click();
  return dialog;
}

test("custom domains: a client's own domain shows its home page at / and its other published pages at /<address>; DNS records for .co.in; one account per domain", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Domains");
  await createPage(page, subAccountId, "Smile offers", "smile-offers", true);
  await createPage(page, subAccountId, "Price list", "price-list", true);
  await createPage(page, subAccountId, "Draft promo", "draft-promo", false);

  // Pasted with https://, capitals and a slash: kept as the bare hostname. A subdomain gets a CNAME, named
  // relative to the domain you buy (smileclinic.co.in, not co.in).
  let dialog = await addDomain(page, subAccountId, "https://Offers.SmileClinic.co.in/", "Smile offers (/smile-offers · unused)");
  await expect(dialog).toBeHidden();
  await expect(page.getByText("offers.smileclinic.co.in added. Now add the DNS record shown.")).toBeVisible();
  const card = page.locator("div.rounded-xl, div.rounded-2xl").filter({ has: page.getByRole("link", { name: "offers.smileclinic.co.in" }) }).last();
  await expect(card.getByText("Add this record where you manage DNS for smileclinic.co.in:")).toBeVisible();
  const cname = card.getByRole("row").filter({ hasText: "CNAME" });
  await expect(cname.getByRole("cell").nth(1)).toHaveText("offers");
  await expect(cname.getByRole("cell").nth(2)).toHaveText("cname.vercel-dns.com");
  await expect(card.getByLabel("Home page")).toHaveValue(/[0-9a-f-]{36}/);

  // Published pages are listed first, then drafts, each with its address; an unpublished home page gets a warning.
  const homeSelect = card.getByLabel("Home page");
  await expect(homeSelect.locator("option").last()).toHaveText("Draft promo (/draft-promo · not published · unused)");
  await expect(card.locator("[data-home-page-unpublished]")).toHaveCount(0);
  await homeSelect.selectOption({ label: "Draft promo (/draft-promo · not published · unused)" });
  await expect(card.locator("[data-home-page-unpublished]")).toContainText("This page isn't published");
  await homeSelect.selectOption({ label: "Smile offers (/smile-offers · unused)" });
  await expect(card.locator("[data-home-page-unpublished]")).toHaveCount(0);

  // Its buttons say which domain they act on; without automatic checks, "Check now" says how it works.
  await page.getByRole("button", { name: "Check offers.smileclinic.co.in now" }).click();
  await expect(page.getByText("Automatic checks aren't set up yet; the domain works once its DNS record is in place.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove offers.smileclinic.co.in" })).toBeVisible();

  // Visitors on the domain: the home page at /, other published pages at their address, drafts and unknown
  // addresses not found.
  const visit = (host: string, path: string) => page.request.get(path, { headers: { "x-forwarded-host": host }, maxRedirects: 0 });
  const home = await visit("offers.smileclinic.co.in", "/");
  expect(home.status()).toBe(200);
  expect(await home.text()).toContain("<title>Smile offers");
  const prices = await visit("offers.smileclinic.co.in", "/price-list");
  expect(prices.status()).toBe(200);
  expect(await prices.text()).toContain("<title>Price list");
  expect((await visit("offers.smileclinic.co.in", "/draft-promo")).status()).toBe(404);
  expect((await visit("offers.smileclinic.co.in", "/no-such-page")).status()).toBe(404);

  // The root domain gets an A record; with no home page, / isn't a page, but addresses work.
  dialog = await addDomain(page, subAccountId, "smileclinic.co.in");
  await expect(dialog).toBeHidden();
  const apex = page.locator("div.rounded-xl, div.rounded-2xl").filter({ has: page.getByRole("link", { name: "smileclinic.co.in", exact: true }) }).last();
  const a = apex.getByRole("row").filter({ hasText: /^A/ });
  await expect(a.getByRole("cell").nth(1)).toHaveText("@");
  await expect(a.getByRole("cell").nth(2)).toHaveText("76.76.21.21");
  expect((await visit("smileclinic.co.in", "/")).status()).toBe(404);
  expect((await visit("smileclinic.co.in", "/price-list")).status()).toBe(200);

  // Not a domain of your own: refused with a reason.
  for (const [input, error] of [
    ["192.168.1.10", "Use a domain name, not an IP address."],
    ["smile.vercel.app", "Use your own domain."],
    ["not a domain", "That doesn't look like a domain."],
  ] as const) {
    dialog = await addDomain(page, subAccountId, input);
    await expect(dialog.getByText(error)).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
  }

  // Another account can't connect a domain that's already connected.
  const other = await (await browser.newContext()).newPage();
  const { subAccountId: otherAccount } = await newWorkspace(other, "Domains2");
  dialog = await addDomain(other, otherAccount, "offers.smileclinic.co.in");
  await expect(dialog.getByText("That domain is already connected to an account.")).toBeVisible();
});
