import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Agency Meta Ads with many client accounts (docs/META_ADS.md "Agency view"): on a computer the left rail searches and
// filters, and its list scrolls on its own instead of stretching the page; on a phone one compact bar shows the client
// and opens a searchable sheet. Both keep ?client= in the address.
/** The content starts right under the bar: no client list in between. */
const gapUnderBar = async (page: Page, heading: string) => {
  const bar = (await page.getByTestId("client-switcher-bar").boundingBox())!;
  const h = (await page.getByRole("heading", { name: heading, level: 2 }).boundingBox())!;
  return h.y - (bar.y + bar.height);
};
/** With SHOTS=<dir>, saves screenshots to look at (not checked). */
const shot = (page: Page, name: string) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }) : Promise.resolve());
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test("agency Meta Ads client switcher: rail search on a computer, a bar and searchable sheet on a phone", async ({ page }) => {
  test.setTimeout(120_000);
  const { agencyId } = await newWorkspace(page, "Switcher");
  await db`insert into sub_accounts (agency_id, name) select ${agencyId}, 'Bulk client ' || lpad(g::text, 3, '0') from generate_series(1, 120) g`;
  const [zeta] = await db<{ id: string }[]>`insert into sub_accounts (agency_id, name) values (${agencyId}, 'Zeta Dental') returning id`;
  const base = `/agency/${agencyId}/meta-ads`;

  // Computer: the rail, with its own scrolling list.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(base);
  const rail = page.getByRole("navigation", { name: "Client accounts" });
  await expect(rail.getByRole("link", { name: /Bulk client 120/ })).toHaveCount(1);
  await expect(page.getByTestId("client-switcher-bar")).toBeHidden();
  const scrolls = await rail.evaluate((el) => el.scrollHeight > el.clientHeight + 10 && el.parentElement!.parentElement!.getBoundingClientRect().height <= window.innerHeight);
  expect(scrolls).toBe(true);
  // The page doesn't grow with 122 clients.
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThan(2000);

  // Search narrows the list; Enter opens the first match.
  const search = page.getByTestId("client-switcher-search").filter({ visible: true });
  await search.fill("client 042");
  await expect(rail.getByRole("link")).toHaveCount(1);
  await search.press("Enter");
  await page.waitForURL(/client=[0-9a-f-]{36}/);
  await expect(page.getByRole("heading", { name: "Bulk client 042", level: 2 })).toBeVisible();
  await expect(rail.getByRole("link", { name: /Bulk client 042/ })).toHaveAttribute("aria-current", "page");
  await rail.scrollIntoViewIfNeeded();
  await shot(page, "desktop-rail");

  // "Linked": none of these clients has an ad account linked.
  // The search stays after a pick (the rail is kept); "All clients" shows again once it's cleared.
  await expect(search).toHaveValue("client 042");
  await search.fill("");
  await page.getByRole("button", { name: /^Linked/ }).filter({ visible: true }).click();
  await expect(rail.getByText("No clients match.")).toBeVisible();
  await page.getByRole("button", { name: /^All/ }).filter({ visible: true }).click();
  await expect(rail.getByRole("link", { name: "All clients" })).toBeVisible();

  // Phone: no rail, one bar at the top of the content.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}?client=all`);
  await expect(page.getByRole("navigation", { name: "Client accounts" })).toBeHidden();
  const bar = page.getByTestId("client-switcher-bar");
  await expect(bar).toContainText("All clients");
  expect(await gapUnderBar(page, "All clients")).toBeLessThan(40);
  expect(await fits(page)).toBe(true);

  // The sheet: search is focused, a pick closes it and opens that client.
  await bar.click();
  const sheet = page.getByRole("dialog", { name: "Choose a client" });
  await expect(sheet.getByTestId("client-switcher-search")).toBeFocused();
  await shot(page, "phone-sheet");
  await sheet.getByTestId("client-switcher-search").fill("zeta");
  await expect(sheet.getByRole("navigation", { name: "Client accounts" }).getByRole("link")).toHaveCount(1);
  await sheet.getByRole("link", { name: /Zeta Dental/ }).click();
  await expect(sheet).toBeHidden();
  await page.waitForURL(new RegExp(`client=${zeta!.id}`));
  await expect(bar).toContainText("Zeta Dental");
  await expect(bar).toContainText("Not linked");
  await bar.scrollIntoViewIfNeeded();
  await shot(page, "phone-bar");
  expect(await gapUnderBar(page, "Zeta Dental")).toBeLessThan(40);
  expect(await fits(page)).toBe(true);

  // Back to All clients from the sheet.
  await bar.click();
  await page.getByRole("dialog", { name: "Choose a client" }).getByRole("link", { name: "All clients" }).click();
  await page.waitForURL(/client=all/);
  await expect(bar).toContainText("All clients");
});
