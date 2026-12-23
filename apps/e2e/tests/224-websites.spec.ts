import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("Websites: create a site, add pages with a sub-item, quick actions, menu toggle and publish", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Sites");
  await page.goto(`/s/${subAccountId}/websites`);
  await expect(page.getByRole("link", { name: "Websites" }).first()).toBeVisible();
  await page.getByRole("button", { name: "New website" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Coaching site");
  await page.getByRole("dialog").getByRole("button", { name: "Create website" }).click();
  await page.waitForURL(/websites\/[0-9a-f-]{36}/, { timeout: 30_000 });
  const websiteId = /websites\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // Home, About, Programs, Contact, then "1:1 Coaching" under Programs in the menu.
  const add = async (title: string, slug: string, under?: string) => {
    await page.getByRole("button", { name: "Add page" }).click();
    const d = page.getByRole("dialog");
    await d.getByLabel("Page name").fill(title);
    await d.getByLabel("Web address").fill(slug);
    if (under) await d.getByLabel("In the menu under").selectOption({ label: under });
    await d.getByRole("button", { name: "Add page" }).click();
    await expect(page.locator(`tr[data-site-page="${title}"]`)).toBeVisible();
  };
  await add("Home", "home");
  await add("About", "about");
  await add("Programs", "programs");
  await add("Contact", "contact");
  await add("1:1 Coaching", "coaching", "Programs");
  const table = page.getByTestId("website-pages");
  await expect(table.locator("tr[data-site-page]")).toHaveCount(5);
  await expect(table.locator('tr[data-site-page="Home"]')).toContainText("Home");

  // Publish the whole site (pages and menu).
  await page.locator("[data-publish-site]").click();
  await expect(page.getByText(/Website published with 5 pages/)).toBeVisible();
  const [site] = await db<{ status: string; published_chrome: { nav: { items: { label: string; children: { label: string }[] }[] } } }[]>`select status, published_chrome from websites where id = ${websiteId}`;
  expect(site!.status).toBe("published");
  expect(site!.published_chrome.nav.items.map((i) => i.label)).toEqual(["Home", "About", "Programs", "Contact"]);
  expect(site!.published_chrome.nav.items[2]!.children.map((c) => c.label)).toEqual(["1:1 Coaching"]);
  // A visitor sees the site's menu and footer on its pages (the renderer: docs/FUNNELS.md "Websites").
  const visitor = await page.context().browser()!.newPage();
  await visitor.goto(`/p/${subAccountId}/about`);
  const header = visitor.locator("[data-site-header]");
  await expect(header.getByRole("link", { name: "About" })).toHaveAttribute("aria-current", "page");
  await expect(header.getByRole("link", { name: "Contact" })).toHaveAttribute("href", `/p/${subAccountId}/contact`);
  await expect(visitor.locator("[data-site-footer]")).toBeVisible();
  // On the app's address the home links keep the home page's own address (nothing is served at /p/<account>).
  await expect(header.getByRole("link", { name: "Home" })).toHaveAttribute("href", `/p/${subAccountId}/home`);
  await expect(header.locator("a.asr-site-logo")).toHaveAttribute("href", `/p/${subAccountId}/home`);
  await header.locator("a.asr-site-logo").click();
  await visitor.waitForURL(`**/p/${subAccountId}/home`);
  await expect(visitor.locator("[data-site-header]").getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
  await visitor.close();

  // Pencil: change About's address inline; the old one redirects.
  const about = table.locator('tr[data-site-page="About"]');
  await about.getByRole("button", { name: 'Change the address of "About"' }).click();
  await about.getByLabel("Web address").fill("about-us");
  await expect(about.getByRole("status")).toContainText("/about will send visitors to /about-us");
  await about.getByLabel("Web address").press("Enter");
  await expect(page.getByText(/The old one, \/about, now sends visitors to \/about-us/)).toBeVisible();
  await expect(about.locator("[data-page-path]")).toContainText("/about-us");
  const res = await page.request.get(`/p/${subAccountId}/about`, { maxRedirects: 0 });
  expect(res.status()).toBe(308);
  expect(res.headers().location).toContain("/about-us");
  expect((await page.request.get(`/p/${subAccountId}/about-us`)).status()).toBe(200);

  // Gear: the quick-settings drawer saves search details.
  await table.locator('tr[data-site-page="Contact"]').getByRole("button", { name: 'Quick settings for "Contact"' }).click();
  const drawer = page.getByRole("dialog", { name: "Quick settings: Contact" });
  await drawer.getByLabel("Search title").fill("Contact us | Coaching");
  await drawer.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  const [contact] = await db<{ title: string }[]>`select content->'seo'->>'title' as title from pages where website_id = ${websiteId} and slug = 'contact'`;
  expect(contact!.title).toBe("Contact us | Coaching");

  // New tab actions are links that open in a new tab.
  await expect(table.locator('tr[data-site-page="Contact"]').getByRole("link", { name: 'Open the page "Contact" in a new tab' })).toHaveAttribute("target", "_blank");
  await expect(table.locator('tr[data-site-page="Contact"]').getByRole("link", { name: 'Edit "Contact" in a new tab' })).toHaveAttribute("target", "_blank");

  // "In menu" off for Contact, then publish: the live menu loses it.
  await table.getByRole("switch", { name: 'Show "Contact" in the menu' }).uncheck();
  await expect(page.getByText(/"Contact" taken out of the menu/)).toBeVisible();
  await page.getByRole("link", { name: "Navigation" }).click();
  await expect(page.locator("[data-menu-item]")).toHaveCount(4);
  await expect(page.locator('[data-menu-item="1:1 Coaching"]')).toHaveAttribute("data-depth", "1");
  await page.locator("[data-publish-menu]").click();
  await expect(page.getByText("Menu and footer published on every page.")).toBeVisible();
  const [after] = await db<{ labels: string[] }[]>`select array(select jsonb_array_elements(published_chrome->'nav'->'items')->>'label') as labels from websites where id = ${websiteId}`;
  expect(after!.labels).toEqual(["Home", "About", "Programs"]);
  // Contact's search title (saved in the drawer above) is still a draft: the menu is live, the badge says only that page waits.
  await expect(page.getByText(/1 page still has unpublished changes/)).toBeVisible();
  await page.reload();
  await expect(page.locator("[data-site-pending]")).toHaveText("1 page has unpublished changes");
  await page.getByRole("link", { name: "Pages", exact: true }).click();
  const contactRow = page.getByTestId("website-pages").locator('tr[data-site-page="Contact"]');
  await expect(contactRow).toContainText("Unpublished changes");
  await contactRow.getByRole("button", { name: 'More actions for "Contact"' }).click();
  await expect(page.getByRole("menuitem", { name: "Remove from website" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Delete page…" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Publish changes" }).click();
  await expect(contactRow).not.toContainText("Unpublished changes");
  await page.reload();
  await expect(page.locator("[data-site-pending]")).toHaveText("Live");
  await page.getByRole("link", { name: "Navigation" }).click();

  // A page folder; drag a page onto it.
  await page.getByRole("link", { name: "Pages", exact: true }).click();
  await page.getByRole("button", { name: "Add a page folder" }).click();
  await page.getByRole("dialog").getByLabel("Folder name").fill("Legal");
  await page.getByRole("dialog").getByRole("button", { name: "Add folder" }).click();
  const folder = page.locator('[data-page-folder^="folder:"]', { hasText: "Legal" });
  await expect(folder).toBeVisible();
  await page.getByTestId("website-pages").locator('tr[data-site-page="Contact"]').dragTo(folder);
  await expect(page.getByText("Moved to Legal.")).toBeVisible();
  await expect(folder).toContainText("1");

  // The list shows the site with its pages.
  await page.goto(`/s/${subAccountId}/websites`);
  await expect(page.locator('tr[data-website-row="Coaching site"]')).toContainText("5");
});

test("All pages: tick pages to add them to a website or publish them; duplicate a website", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Bulk");
  await page.goto(`/s/${subAccountId}/websites`);
  await page.getByRole("button", { name: "New website" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Studio");
  await page.getByRole("dialog").getByRole("button", { name: "Create website" }).click();
  await page.waitForURL(/websites\/[0-9a-f-]{36}/, { timeout: 30_000 });
  const websiteId = /websites\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByRole("button", { name: "Add page" }).click();
  await page.getByRole("dialog").getByLabel("Page name").fill("Welcome");
  await page.getByRole("dialog").getByLabel("Web address").fill("welcome");
  await page.getByRole("dialog").getByRole("button", { name: "Add page" }).click();
  await expect(page.locator('tr[data-site-page="Welcome"]')).toBeVisible();
  await db`insert into pages (agency_id, sub_account_id, title, slug, content)
    select agency_id, id, 'Lonely page', 'lonely', '{"sections": []}'::jsonb from sub_accounts where id = ${subAccountId}`;

  // All pages: tick the unassigned page, add it to the website.
  await page.goto(`/s/${subAccountId}/pages`);
  await page.locator('tr[data-page-row="Lonely page"]').getByRole("checkbox", { name: "Select Lonely page" }).check();
  await expect(page.locator("[data-bulk-bar]")).toContainText("1 selected");
  await page.locator("[data-bulk-bar]").getByRole("button", { name: "Add to website…" }).click();
  await page.getByRole("dialog").getByLabel("Website", { exact: true }).selectOption({ label: "Studio" });
  await page.getByRole("dialog").getByRole("button", { name: "Add to website" }).click();
  await expect(page.getByText("1 page added to Studio.")).toBeVisible();
  const [moved] = await db<{ website_id: string | null }[]>`select website_id from pages where sub_account_id = ${subAccountId} and slug = 'lonely'`;
  expect(moved!.website_id).toBe(websiteId);
  await expect(page.locator('section[data-page-group="website"]', { hasText: "Studio" }).locator('tr[data-page-row="Lonely page"]')).toBeVisible();

  // Publish the ticked pages.
  await page.locator('tr[data-page-row="Lonely page"]').getByRole("checkbox", { name: "Select Lonely page" }).check();
  await page.locator('tr[data-page-row="Welcome"]').getByRole("checkbox", { name: "Select Welcome" }).check();
  await page.locator("[data-bulk-bar]").getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("2 pages published.")).toBeVisible();
  const live = await db<{ n: number }[]>`select count(*)::int as n from pages where website_id = ${websiteId} and published_content is not null`;
  expect(live[0]!.n).toBe(2);

  // Unpublish a ticked page (asks first): it goes offline and keeps its draft; publish it again.
  await page.locator('tr[data-page-row="Lonely page"]').getByRole("checkbox", { name: "Select Lonely page" }).check();
  page.once("dialog", (d) => void d.accept());
  await page.locator("[data-bulk-bar]").getByRole("button", { name: "Unpublish" }).click();
  await expect(page.getByText("1 page taken offline.")).toBeVisible();
  const [offline] = await db<{ live: boolean; draft: boolean }[]>`select published_at is not null as live, content is not null as draft from pages where sub_account_id = ${subAccountId} and slug = 'lonely'`;
  expect(offline).toEqual({ live: false, draft: true });
  await page.locator('tr[data-page-row="Lonely page"]').getByRole("checkbox", { name: "Select Lonely page" }).check();
  await page.locator("[data-bulk-bar]").getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("1 page published.")).toBeVisible();

  // Publish the website from the list's row menu; then Open live site opens its home page.
  await page.goto(`/s/${subAccountId}/websites`);
  await page.getByRole("button", { name: "Studio options" }).click();
  await page.getByRole("menuitem", { name: "Publish", exact: true }).click();
  await expect(page.getByText('"Studio" published: the menu and footer are on every page.')).toBeVisible();
  await expect(page.locator('tr[data-website-row="Studio"]')).toContainText("Live");
  await page.getByRole("button", { name: "Studio options" }).click();
  await expect(page.getByRole("menuitem", { name: "Open live site" })).toHaveAttribute("href", `/p/${subAccountId}/welcome`);
  await page.keyboard.press("Escape");

  // Duplicate the website from the list: a draft copy with copies of both pages.
  await page.getByRole("button", { name: "Studio options" }).click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(page.getByText('Copied as "Studio (copy)" with 2 draft pages.')).toBeVisible();
  await page.waitForURL((u) => /websites\/[0-9a-f-]{36}/.test(u.pathname) && !u.pathname.includes(websiteId), { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Studio (copy)" })).toBeVisible();
  const copyId = /websites\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const copies = await db<{ slug: string; published: boolean }[]>`select slug, published_content is not null as published from pages where website_id = ${copyId} order by slug`;
  expect(copies).toEqual([
    { slug: "lonely-copy", published: false },
    { slug: "welcome-copy", published: false },
  ]);

  // The copy's Pages tab: tick every page and publish them, then take one out of the website (the page is kept).
  const pagesTable = page.getByTestId("website-pages");
  await expect(pagesTable.locator("tr[data-site-page]")).toHaveCount(2);
  await pagesTable.getByRole("checkbox", { name: "Select every page shown" }).check();
  await expect(page.locator("[data-site-bulk-bar]")).toContainText("2 pages ticked");
  await page.locator("[data-site-bulk-bar]").getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("2 pages published.")).toBeVisible();
  const liveCopies = await db<{ n: number }[]>`select count(*)::int as n from pages where website_id = ${copyId} and published_content is not null`;
  expect(liveCopies[0]!.n).toBe(2);
  // A live page's row menu: Unpublish page (asks first).
  await pagesTable.locator('tr[data-site-page="Lonely page (copy)"]').getByRole("button", { name: 'More actions for "Lonely page (copy)"' }).click();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("menuitem", { name: "Unpublish page" }).click();
  await expect(page.getByText("1 page taken offline.")).toBeVisible();
  const [copyOffline] = await db<{ live: boolean }[]>`select published_at is not null as live from pages where website_id = ${copyId} and slug = 'lonely-copy'`;
  expect(copyOffline!.live).toBe(false);
  await expect(pagesTable.locator('tr[data-site-page="Lonely page (copy)"]')).toContainText("Draft");
  await pagesTable.getByRole("checkbox", { name: "Select Lonely page (copy)" }).check();
  await page.locator("[data-site-bulk-bar]").getByRole("button", { name: "Remove from website" }).click();
  await expect(page.getByText("1 page taken out of the website. The pages are kept.")).toBeVisible();
  await expect(pagesTable.locator("tr[data-site-page]")).toHaveCount(1);
  const [kept] = await db<{ website_id: string | null }[]>`select website_id from pages where sub_account_id = ${subAccountId} and slug = 'lonely-copy'`;
  expect(kept!.website_id).toBeNull();

  // Move the other page to the first website.
  await pagesTable.getByRole("checkbox", { name: "Select Welcome (copy)" }).check();
  await page.locator("[data-site-bulk-bar]").getByRole("button", { name: "Move to website" }).click();
  await page.getByRole("menuitem", { name: "Studio", exact: true }).click();
  await expect(page.getByText("1 page moved to Studio. Add them to its menu there.")).toBeVisible();
  await expect(pagesTable).toBeHidden();
  const [movedCopy] = await db<{ website_id: string | null }[]>`select website_id from pages where sub_account_id = ${subAccountId} and slug = 'welcome-copy'`;
  expect(movedCopy!.website_id).toBe(websiteId);
  const [copySite] = await db<{ home_page_id: string | null }[]>`select home_page_id from websites where id = ${copyId}`;
  expect(copySite!.home_page_id).toBeNull();

  // All pages: tick the page taken out and delete it for good.
  await page.goto(`/s/${subAccountId}/pages`);
  await page.locator('tr[data-page-row="Lonely page (copy)"]').getByRole("checkbox", { name: "Select Lonely page (copy)" }).check();
  await page.locator("[data-bulk-bar]").getByRole("button", { name: "Delete…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete pages" }).click();
  await expect(page.getByText("1 page deleted.")).toBeVisible();
  const gone = await db<{ n: number }[]>`select count(*)::int as n from pages where sub_account_id = ${subAccountId} and slug = 'lonely-copy'`;
  expect(gone[0]!.n).toBe(0);

  // Delete the copy (no pages left in it), then Studio with "Also delete its pages".
  await page.goto(`/s/${subAccountId}/websites`);
  await page.getByRole("button", { name: "Studio (copy) options" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete website", exact: true }).click();
  await expect(page.getByText("Website deleted. Its pages are kept.")).toBeVisible();
  await expect(page.locator('tr[data-website-row="Studio (copy)"]')).toBeHidden();
  await page.getByRole("button", { name: "Studio options" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("checkbox", { name: /Also delete its pages/ }).check();
  await page.getByRole("dialog").getByRole("button", { name: "Delete website and pages" }).click();
  await expect(page.getByText("Website deleted. 3 pages deleted.")).toBeVisible();
  const rest = await db<{ n: number }[]>`select count(*)::int as n from pages where sub_account_id = ${subAccountId}`;
  expect(rest[0]!.n).toBe(0);
  const sites = await db<{ n: number }[]>`select count(*)::int as n from websites where sub_account_id = ${subAccountId}`;
  expect(sites[0]!.n).toBe(0);
});

test("Website Domain tab: connect a domain and set its 404 page and favicon there", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Sitedomain");
  await page.goto(`/s/${subAccountId}/websites`);
  await page.getByRole("button", { name: "New website" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Domain site");
  await page.getByRole("dialog").getByRole("button", { name: "Create website" }).click();
  await page.waitForURL(/websites\/[0-9a-f-]{36}/, { timeout: 30_000 });
  const websiteId = /websites\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  for (const [title, slug] of [["Home", "home"], ["Oops", "oops"]] as const) {
    await page.getByRole("button", { name: "Add page" }).click();
    await page.getByRole("dialog").getByLabel("Page name").fill(title);
    await page.getByRole("dialog").getByLabel("Web address").fill(slug);
    await page.getByRole("dialog").getByRole("button", { name: "Add page" }).click();
    await expect(page.locator(`tr[data-site-page="${title}"]`)).toBeVisible();
  }

  const host = "www.site-domain-e2e.example.com";
  await page.goto(`/s/${subAccountId}/pages/domains`);
  await page.getByRole("button", { name: "Add domain" }).first().click();
  await page.getByRole("dialog").getByLabel("Domain").fill(host);
  await page.getByRole("dialog").getByRole("button", { name: "Add domain" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  await page.goto(`/s/${subAccountId}/websites/${websiteId}?tab=domain`);
  await page.getByLabel("Connect a domain").selectOption({ label: `${host} (waiting for DNS)` });
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.getByText("Domain connected. Its root now opens the home page.")).toBeVisible();
  await expect(page.getByText(`404 page and favicon of ${host}`)).toBeVisible();
  await page.getByLabel("404 page").selectOption({ label: "Oops (/oops · not published · unused)" });
  await page.getByLabel("Favicon").fill("https://cdn.example.com/icon.png");
  await page.getByRole("button", { name: "Save site settings" }).click();
  await expect(page.getByText("Site settings saved.")).toBeVisible();
  const [d] = await db<{ title: string | null; favicon_url: string | null }[]>`
    select p.title, d.favicon_url from domains d left join pages p on p.id = d.not_found_page_id where d.hostname = ${host}`;
  expect(d).toEqual({ title: "Oops", favicon_url: "https://cdn.example.com/icon.png" });
});

test("Websites list: search by page address, sort, and tick websites to publish and delete them together", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Sitebulk");
  for (const name of ["Alpha", "Beta"]) {
    await page.goto(`/s/${subAccountId}/websites`);
    await page.getByRole("button", { name: "New website" }).first().click();
    await page.getByRole("dialog").getByLabel("Name").fill(name);
    await page.getByRole("dialog").getByRole("button", { name: "Create website" }).click();
    await page.waitForURL(/websites\/[0-9a-f-]{36}/, { timeout: 30_000 });
  }
  await page.goto(`/s/${subAccountId}/websites`);
  const table = page.getByTestId("websites-table");

  // A website with no pages: "Open live site" is in its menu, greyed out with what to do first.
  await page.getByRole("button", { name: "Alpha options" }).click();
  const openLive = page.getByRole("menuitem", { name: /Open live site/ });
  await expect(openLive).toHaveAttribute("aria-disabled", "true");
  await expect(openLive).toContainText("Add a page first.");
  await page.keyboard.press("Escape");

  // Rename from the row menu (and back).
  for (const [from, to] of [["Alpha", "Alpha Studio"], ["Alpha Studio", "Alpha"]] as const) {
    await page.getByRole("button", { name: `${from} options` }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.getByRole("dialog").getByLabel("Website name").fill(to);
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(`Renamed to "${to}".`)).toBeVisible();
    await expect(table.locator(`tr[data-website-row="${to}"]`)).toBeVisible();
  }

  // Search finds a website by one of its pages' addresses; Sort by name puts Alpha first.
  await db`insert into pages (agency_id, sub_account_id, title, slug, content, website_id)
    select w.agency_id, w.sub_account_id, 'Retreat dates', 'retreat-dates', '{"sections": []}'::jsonb, w.id from websites w where w.sub_account_id = ${subAccountId} and w.name = 'Beta'`;
  await page.reload();
  await page.getByPlaceholder("Search by name, page or domain").fill("retreat-dates");
  await expect(table.locator("tr[data-website-row]")).toHaveCount(1);
  await expect(table.locator('tr[data-website-row="Beta"]')).toBeVisible();
  await page.getByPlaceholder("Search by name, page or domain").fill("");
  await page.getByRole("combobox", { name: "Sort" }).selectOption("name");
  await expect(table.locator("tr[data-website-row]").first()).toHaveAttribute("data-website-row", "Alpha");
  await page.getByRole("combobox", { name: "Sort" }).selectOption("pages");
  await expect(table.locator("tr[data-website-row]").first()).toHaveAttribute("data-website-row", "Beta");

  await table.getByRole("checkbox", { name: "Select every website shown" }).check();
  const bar = page.locator("[data-websites-bulk-bar]");
  await expect(bar).toContainText("2 selected");
  await bar.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("2 websites published: the menu and footer are on every page, and 1 page went live.")).toBeVisible();
  await expect(table.locator('tr[data-website-row="Alpha"]')).toContainText("Live");
  await expect(table.locator('tr[data-website-row="Beta"]')).toContainText("Live");

  await table.getByRole("checkbox", { name: "Select Alpha" }).check();
  await table.getByRole("checkbox", { name: "Select Beta" }).check();
  await bar.getByRole("button", { name: "Delete…" }).click();
  await expect(page.getByRole("dialog")).toContainText("Delete 2 websites?");
  await page.getByRole("dialog").getByRole("button", { name: "Delete websites", exact: true }).click();
  await expect(page.getByText("2 websites deleted. Their pages are kept.")).toBeVisible();
  const left = await db<{ n: number }[]>`select count(*)::int as n from websites where sub_account_id = ${subAccountId}`;
  expect(left[0]!.n).toBe(0);
});
