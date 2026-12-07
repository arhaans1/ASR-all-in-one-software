import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

test("pages: Gallery, Logos, Header menu and Footer sections: set up in the editor, shown on the live page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Gallery");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Clinic");
  await dialog.getByLabel("Web address").fill("clinic-gallery");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "Our clinic", body: "Hello." }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  const section = (label: string) => page.locator("div.group\\/section").filter({ has: page.getByText(label, { exact: true }) });

  // The AI can't fill picture sections, so they're only offered as blank ones.
  await page.getByRole("button", { name: "Add section" }).first().click();
  const add = page.getByRole("dialog", { name: "Add a section" });
  await expect(add.getByRole("combobox", { name: "Section type" }).locator("option", { hasText: "Gallery" })).toHaveCount(0);
  await add.getByRole("button", { name: "Gallery", exact: true }).click();
  await expect(section("Gallery").getByText("Add an image link in section settings").first()).toBeVisible();
  await expect(section("Gallery").getByRole("button", { name: "Rewrite with AI" })).toHaveCount(0);

  // Two of the three pictures get an image; the third stays empty (left out on the live page).
  await section("Gallery").getByRole("button", { name: "Links, images & items" }).click();
  const sheet = page.getByRole("dialog", { name: "Gallery settings" });
  await sheet.getByRole("textbox", { name: "Image link (https://…)" }).nth(0).fill("https://images.example.com/before.jpg");
  await sheet.getByRole("textbox", { name: "Image description (for accessibility)" }).nth(0).fill("Before treatment");
  await sheet.getByRole("textbox", { name: "Image link (https://…)" }).nth(1).fill("https://images.example.com/after.jpg");
  await sheet.getByRole("textbox", { name: "Image description (for accessibility)" }).nth(1).fill("After treatment");
  await page.keyboard.press("Escape");

  // A Logos strip below it: one logo with a picture, the rest show their names.
  await section("Gallery").getByRole("button", { name: "Add section" }).click();
  await add.getByRole("button", { name: "Logos", exact: true }).click();
  await section("Logos").getByRole("button", { name: "Links, images & items" }).click();
  const logos = page.getByRole("dialog", { name: "Logos settings" });
  await logos.getByRole("textbox", { name: "Image link (https://…)" }).nth(0).fill("https://images.example.com/times.png");
  await logos.getByRole("textbox", { name: "Image description (for accessibility)" }).nth(0).fill("The Times");
  await page.keyboard.press("Escape");

  // A menu bar at the top (the business name until a logo is set) and a footer with its own links.
  await page.getByRole("button", { name: "Add section" }).first().click();
  await expect(add.getByRole("combobox", { name: "Section type" }).locator("option", { hasText: "Header menu" })).toHaveCount(0);
  await add.getByRole("button", { name: "Header menu", exact: true }).click();
  await section("Header menu").getByRole("button", { name: "Move up" }).click();
  await section("Header menu").getByRole("button", { name: "Links, images & items" }).click();
  const header = page.getByRole("dialog", { name: "Header menu settings" });
  await expect(header.getByRole("checkbox", { name: "Stay at the top while scrolling" })).toBeChecked();
  await header.getByRole("textbox", { name: "Link", exact: true }).nth(2).fill("https://example.com/faq");
  await page.keyboard.press("Escape");

  await section("Logos").getByRole("button", { name: "Add section" }).click();
  await add.getByRole("button", { name: "Footer", exact: true }).click();

  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  const saved = await eventually(async () => {
    const [row] = await db`select content from pages where id = ${pageId}`;
    const types = (row!.content.sections as { type: string }[]).map((s) => s.type);
    return types.includes("footer") ? row!.content.sections : undefined;
  }, "the saved sections");
  expect(saved.map((s: { type: string }) => s.type)).toEqual(["header", "text", "gallery", "logos", "footer"]);

  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  const visitor = await browser.newPage();
  await visitor.goto(`/p/${subAccountId}/clinic-gallery`);
  const gallery = visitor.locator("figure");
  await expect(gallery).toHaveCount(2);
  await expect(visitor.getByRole("img", { name: "Before treatment" })).toHaveAttribute("src", "https://images.example.com/before.jpg");
  await expect(visitor.getByRole("img", { name: "After treatment" })).toHaveAttribute("src", "https://images.example.com/after.jpg");
  await expect(visitor.getByText("Add an image link")).toHaveCount(0);
  await expect(visitor.getByText("As featured in")).toBeVisible();
  await expect(visitor.getByRole("img", { name: "The Times" })).toHaveAttribute("src", "https://images.example.com/times.png");
  await expect(visitor.getByRole("listitem").filter({ hasText: "Company 2" })).toBeVisible();

  // The menu bar sticks to the top; its links go to the sections (or other sites, in a new tab).
  const nav = visitor.getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link", { name: "Pricing" })).toHaveAttribute("href", "#pricing");
  await expect(nav.getByRole("link", { name: "FAQ" })).toHaveAttribute("href", "https://example.com/faq");
  await expect(nav.getByRole("link", { name: "FAQ" })).toHaveAttribute("target", "_blank");
  await expect(visitor.getByRole("banner").getByText("Your business")).toBeVisible();
  await visitor.mouse.wheel(0, 2000);
  await expect.poll(() => visitor.getByRole("banner").evaluate((h) => Math.round(h.getBoundingClientRect().top))).toBe(0);

  // The footer section replaces the plain "© year" line (shown once, under the footer's own links).
  const footer = visitor.getByRole("contentinfo");
  await expect(footer).toHaveCount(1);
  await expect(footer.getByText("Your address")).toBeVisible();
  await expect(footer.getByText("Privacy policy")).toBeVisible();
  await expect(footer.getByText(`© ${new Date().getFullYear()}`)).toBeVisible();

  // On a phone the links fold into a menu button.
  await visitor.setViewportSize({ width: 390, height: 800 });
  await expect(nav.getByRole("link", { name: "Pricing" })).toBeHidden();
  await visitor.locator('summary[aria-label="Menu"]').click();
  await expect(visitor.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Pricing" })).toBeVisible();
});

test("pages: a Map section shows the address on Google Maps with a directions link; without an address it's left out", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "MapSec");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Visit us");
  await dialog.getByLabel("Web address").fill("visit-map");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await db`update pages set content = jsonb_set(content, '{sections}', ${db.json([{ id: "t1", type: "text", heading: "Our clinic", body: "Hello." }])}::jsonb) where id = ${pageId}`;
  await page.reload();

  await page.getByRole("button", { name: "Add section" }).first().click();
  await page.getByRole("dialog", { name: "Add a section" }).getByRole("button", { name: "Map", exact: true }).click();
  const map = page.locator("div.group\\/section").filter({ has: page.getByText("Map", { exact: true }) });
  await expect(map.getByText("Add the address in section settings")).toBeVisible();

  // An empty map isn't shown to visitors.
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();
  const visitor = await browser.newPage();
  await visitor.goto(`/p/${subAccountId}/visit-map`);
  await expect(visitor.getByText("Our clinic")).toBeVisible();
  await expect(visitor.locator("iframe")).toHaveCount(0);
  await expect(visitor.getByText("Find us")).toHaveCount(0);

  await map.getByRole("button", { name: "Links, images & items" }).click();
  const sheet = page.getByRole("dialog", { name: "Map settings" });
  await sheet.getByLabel("Address").fill("12 MG Road, Bengaluru");
  await sheet.getByLabel("Zoom").selectOption({ label: "Street" });
  await page.keyboard.press("Escape");
  await expect(map.locator('iframe[title="Map: 12 MG Road, Bengaluru"]')).toBeAttached();
  await page.getByRole("button", { name: "Update live page" }).click();
  await expect(page.getByRole("button", { name: "Live", exact: true })).toBeVisible();

  await visitor.reload();
  await expect(visitor.getByRole("heading", { name: "Find us" })).toBeVisible();
  await expect(visitor.locator('iframe[title="Map: 12 MG Road, Bengaluru"]')).toHaveAttribute("src", "https://www.google.com/maps?q=12%20MG%20Road%2C%20Bengaluru&z=17&output=embed");
  await expect(visitor.getByRole("link", { name: "Get directions" })).toHaveAttribute("href", "https://www.google.com/maps/dir/?api=1&destination=12%20MG%20Road%2C%20Bengaluru");
});
