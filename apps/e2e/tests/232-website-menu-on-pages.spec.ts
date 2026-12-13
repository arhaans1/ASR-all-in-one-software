import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/FUNNELS.md "Websites": every published page of a published website shows the site's header menu and footer,
// light pages (/cdn/p, /site) and pages the Next.js app renders (an Order form section: /cdn/p-page, /p) alike; links go
// to the pages' live addresses, the current page is marked. Pages in no website look as before. The signed-in preview
// shows the site's draft menu, and so does the builder's canvas (read-only).

const text = (heading: string) => ({ id: `t-${heading.toLowerCase().replace(/\W+/g, "-")}`, type: "text", heading, body: "Welcome." });

test("published website pages show the site's header menu and footer", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "SiteMenu");
  const [account] = await db<{ agency_id: string }[]>`select agency_id from sub_accounts where id = ${subAccountId}`;
  const agencyId = account!.agency_id;
  const add = async (title: string, slug: string, sections: unknown[]) => {
    const content = { theme: { primaryColor: "#0e7490", style: "light", font: "sans" }, seo: { title, description: "" }, sections, popup: null };
    const [row] = await db<{ id: string }[]>`
      insert into pages (agency_id, sub_account_id, title, slug, content, published_content, published_at)
      values (${agencyId}, ${subAccountId}, ${title}, ${slug}, ${db.json(content as never)}, ${db.json(content as never)}, now())
      returning id`;
    return row!.id;
  };
  const home = await add("Home", "home", [text("Smile wide")]);
  // An Order form section: rendered by the Next.js app, not as a light page.
  const shop = await add("Shop", "shop", [text("Our shop"), { id: "co1", type: "checkout", heading: "Buy", subheading: null, productId: null }]);
  const alone = await add("Alone", "alone", [text("Not in the site")]);

  const chrome = (label: string) => ({
    name: "Smile Dental",
    nav: { items: [{ id: "n1", label: "Home", pageId: home }, { id: "n2", label, pageId: shop }], cta: { label: "Book now", href: "https://example.com/book" } },
    footer: { text: "Open Monday to Saturday", links: [{ id: "f1", label: "Privacy", href: "https://example.com/privacy" }], showMenu: true },
    theme: { primaryColor: "#0e7490" },
  });
  const published = chrome("Shop");
  const [site] = await db<{ id: string }[]>`
    insert into websites (agency_id, sub_account_id, name, home_page_id, nav, footer, theme, status, published_chrome, published_at)
    values (${agencyId}, ${subAccountId}, 'Smile Dental', ${home}, ${db.json({ ...published.nav, items: [published.nav.items[0], { ...published.nav.items[1], label: "Shop (draft)" }] } as never)},
      ${db.json(published.footer as never)}, ${db.json(published.theme as never)}, 'published', ${db.json(published as never)}, now())
    returning id`;
  const websiteId = site!.id;
  await db`update pages set website_id = ${websiteId} where id in (${home}, ${shop})`;

  const visitor = await browser.newPage();
  // A light page.
  await visitor.goto(`/p/${subAccountId}/home`);
  const header = visitor.locator("[data-site-header]");
  await expect(header).toBeVisible();
  await expect(visitor.getByRole("heading", { name: "Smile wide" })).toBeVisible();
  await expect(header.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  await expect(header.getByRole("link", { name: "Shop" })).toHaveAttribute("href", `/p/${subAccountId}/shop`);
  await expect(header.getByRole("link", { name: "Book now" })).toHaveAttribute("href", "https://example.com/book");
  const footer = visitor.locator("[data-site-footer]");
  await expect(footer.getByText("Open Monday to Saturday")).toBeVisible();
  await expect(footer.getByRole("link", { name: "Privacy" })).toBeVisible();
  await expect(footer.getByRole("link", { name: "Shop" })).toBeVisible();
  // The site's footer takes the place of the page's plain "© year business" line.
  await expect(visitor.getByText(/^© \d{4} /)).toHaveCount(0);
  // The header sits above the page's sections, the footer below them.
  const [h, body, f] = await Promise.all([header.boundingBox(), visitor.getByRole("heading", { name: "Smile wide" }).boundingBox(), footer.boundingBox()]);
  expect(h!.y).toBeLessThan(body!.y);
  expect(f!.y).toBeGreaterThan(body!.y);

  // Through the menu to a page the Next.js app renders: the same header, now with Shop marked.
  await header.getByRole("link", { name: "Shop" }).click();
  await visitor.waitForURL(`**/p/${subAccountId}/shop`);
  await expect(visitor.getByRole("heading", { name: "Our shop" })).toBeVisible();
  await expect(visitor.locator("[data-site-header]").getByRole("link", { name: "Shop" })).toHaveAttribute("aria-current", "page");
  await expect(visitor.locator("[data-site-footer]").getByText("Open Monday to Saturday")).toBeVisible();

  // A page in no website looks as before.
  await visitor.goto(`/p/${subAccountId}/alone`);
  await expect(visitor.getByRole("heading", { name: "Not in the site" })).toBeVisible();
  await expect(visitor.locator("[data-site-header]")).toHaveCount(0);
  await expect(visitor.locator("[data-site-footer]")).toHaveCount(0);
  await expect(visitor.getByText(/^© \d{4} /)).toBeVisible();
  await visitor.close();

  // The signed-in preview shows the site's draft menu (the changed label), not the published one.
  await page.goto(`/preview/${subAccountId}/${home}`);
  await expect(page.locator("[data-site-header]").getByRole("link", { name: "Shop (draft)" })).toBeVisible();
  await page.goto(`/preview/${subAccountId}/${alone}`);
  await expect(page.getByRole("heading", { name: "Not in the site" })).toBeVisible();
  await expect(page.locator("[data-site-header]")).toHaveCount(0);

  // The builder draws the site's draft menu and footer around the page, read-only, with a link to edit them.
  await page.goto(`/s/${subAccountId}/pages/${home}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await expect(canvas.getByRole("heading", { name: "Smile wide" })).toBeVisible();
  await expect(canvas.locator("[data-site-header]").getByRole("link", { name: "Shop (draft)" })).toBeVisible();
  await expect(canvas.locator("[data-site-footer]").getByText("Open Monday to Saturday")).toBeVisible();
  await expect(canvas.getByRole("link", { name: "Website menu · Edit" })).toHaveAttribute("href", `/s/${subAccountId}/websites/${websiteId}`);
  await expect(canvas.getByRole("link", { name: "Website footer · Edit" })).toBeVisible();
  // The menu and footer aren't part of the page: Layers lists only the page's own parts.
  await expect(canvas.locator("[data-builder-site] [data-node-id]")).toHaveCount(0);
  await expect(canvas.getByText(/^© \d{4} /)).toHaveCount(0);
  // A page in no website: just the page.
  await page.goto(`/s/${subAccountId}/pages/${alone}?builder=new`);
  await expect(canvas.getByRole("heading", { name: "Not in the site" })).toBeVisible();
  await expect(canvas.locator("[data-builder-site]")).toHaveCount(0);
});
