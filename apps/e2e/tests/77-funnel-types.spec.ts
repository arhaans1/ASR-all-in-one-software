import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

const KINDS = ["Free webinar", "Paid webinar", "Long-form call booking", "VSL call booking", "Paid VSL call booking", "CAM"] as const;

async function createFunnel(page: Page, subAccountId: string, kind: string, name: string) {
  await page.goto(`/s/${subAccountId}/funnels`);
  await page.getByRole("button", { name: "Create funnel" }).first().click();
  await page.getByRole("radio", { name: new RegExp(`^${kind}`) }).click();
  await page.getByLabel("Funnel name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Create funnel" }).click();
  await page.waitForURL(/funnels\/[0-9a-f-]{36}/, { timeout: 30_000 });
  return /funnels\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

// Every funnel type: created, published, and each of its pages opens for a visitor without leftovers from the
// template (unfilled {{fields}}, "undefined", "NaN", "null" shown as text) and without errors in the browser.
for (const kind of KINDS) {
  test(`Funnel type "${kind}": created as a draft, published, every page opens for a visitor with no unfilled fields`, async ({ page, browser }) => {
    const { subAccountId } = await newWorkspace(page, kind.split(" ")[0]!);
    const name = `${kind} test`;
    const funnelId = await createFunnel(page, subAccountId, kind, name);
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();

    // The funnel page itself shows no leftovers either.
    const own = await page.locator("main").innerText();
    expect(own).not.toMatch(/undefined|NaN|\[object Object\]/);

    // Call funnels: the booking calendar picked in the settings is the one the booking page shows.
    const calls = kind.includes("call") || kind === "CAM";
    if (calls) {
      await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
      await page.getByRole("button", { name: "New calendar" }).first().click();
      await page.getByRole("dialog").getByLabel("Name").fill("Discovery call");
      await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
      await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
      await page.goto(`/s/${subAccountId}/funnels/${funnelId}?tab=settings`);
      await page.getByLabel("Booking calendar").selectOption({ label: "Discovery call" });
      await page.getByRole("button", { name: "Save settings" }).click();
      await expect(page.getByText("Funnel settings saved.")).toBeVisible();
      await page.goto(`/s/${subAccountId}/funnels/${funnelId}`);
    }

    await page.getByRole("button", { name: "Publish funnel" }).click();
    const anyway = page.getByRole("button", { name: "Publish anyway" });
    await expect(anyway.or(page.getByRole("button", { name: "Unpublish" }))).toBeVisible();
    if (await anyway.isVisible()) await anyway.click();
    await expect(page.getByRole("button", { name: "Unpublish" })).toBeVisible();

    const pages = await db<{ slug: string; title: string; published: boolean }[]>`
      select p.slug, p.title, p.published_at is not null as published from funnel_steps s join pages p on p.id = s.page_id
      where s.funnel_id = ${funnelId} order by s.position`;
    expect(pages.length).toBeGreaterThan(0);
    expect(pages.filter((p) => !p.published).map((p) => p.title)).toEqual([]);

    const visitor = await (await browser.newContext()).newPage();
    const errors: string[] = [];
    visitor.on("pageerror", (e) => errors.push(`${visitor.url()}: ${e.message}`));
    const links: string[] = [];
    for (const p of pages) {
      const res = await visitor.goto(`/p/${subAccountId}/${p.slug}`);
      expect(res!.status(), p.slug).toBe(200);
      const text = await visitor.locator("body").innerText();
      expect(text, p.slug).not.toMatch(/\{\{[^}]*\}\}/);
      expect(text, p.slug).not.toMatch(/\bundefined\b|\bNaN\b|\[object Object\]/);
      expect(text, p.slug).not.toMatch(/(^|\s)null(\s|$)/);
      // Its buttons and links go somewhere that opens (checkout, booking, webinar room, the next page).
      const hrefs = await visitor.locator("a[href]").evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).href));
      for (const href of new Set(hrefs)) {
        const u = new URL(href);
        if (u.origin !== new URL(visitor.url()).origin || u.hash && u.pathname === new URL(visitor.url()).pathname) continue;
        const r = await visitor.request.get(href, { maxRedirects: 5 });
        links.push(`${r.status()} ${u.pathname}`);
        expect(r.status(), `${p.slug} → ${u.pathname}`).toBeLessThan(400);
      }
    }
    expect(errors).toEqual([]);
    if (calls) {
      const book = pages.find((p) => p.slug.endsWith("-book"))!;
      await visitor.goto(`/p/${subAccountId}/${book.slug}`);
      await expect(visitor.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ }).first()).toBeVisible();
    }
  });
}
