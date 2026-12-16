import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/CUSTOM-PAGES.md "Custom code": a custom code section is always as wide as the page and exactly as tall as its
// content, measured again when the screen changes size. A header that stacks on phones used to keep its first height
// (cut off, with its own scrollbar) and, with "html,body{height:100%}", could never shrink back (a gap underneath).

// Playwright starts Chromium with --hide-scrollbars; this test checks there's no inner scrollbar, so it draws them.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"], ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}) } });

const HEADER = `<style>
html,body{height:100%}
.wrap{display:flex;gap:16px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.steps{display:flex;gap:8px}.step{padding:8px 12px;border:1px solid #ccc;border-radius:8px}
.warn{margin-top:16px;padding:12px;background:#fee;border-radius:8px}
@media (max-width:600px){.wrap{flex-direction:column}.steps{flex-direction:column;width:100%}}
</style>
<div class="wrap"><div id="logo" style="width:160px;height:40px;background:#111"></div>
<div class="steps"><div class="step">1. Watch</div><div class="step">2. Book</div><div class="step">3. Call</div></div></div>
<div class="warn" id="warn">This page is available for 24 hours only. Watch the full video before you book your strategy call with our team.</div>`;

async function newPage(page: Page, subAccountId: string, slug: string) {
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Watch page");
  await dialog.getByLabel("Web address").fill(slug);
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  return /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

type Fit = { frame: number; frameWidth: number; pageWidth: number; content: number; scroll: boolean; gap: number };

/** The code frame's size against its content, once it has settled. */
async function fit(page: Page): Promise<Fit> {
  const frame = page.locator('iframe[title="Custom section"]');
  const inner = page.frameLocator('iframe[title="Custom section"]');
  await expect(inner.locator("#warn")).toBeVisible();
  let last: Fit | null = null;
  await expect(async () => {
    const outer = await frame.evaluate((f) => {
      const r = f.getBoundingClientRect();
      // The code section's own box: the frame fills it, so no blank space is left under the content.
      const section = f.closest("section")!.getBoundingClientRect();
      return { frame: Math.round(r.height), frameWidth: Math.round(r.width), pageWidth: document.documentElement.clientWidth, gap: Math.round(section.bottom - r.bottom) };
    });
    const content = await inner.locator("body").evaluate(() => {
      const e = document.documentElement;
      const warn = document.getElementById("warn")!.getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(document.body).paddingBottom) || 0;
      return { content: Math.ceil(warn.bottom + pad), scroll: e.scrollHeight > e.clientHeight + 1 || document.body.scrollHeight > document.body.clientHeight + 1 && getComputedStyle(document.body).overflowY !== "visible" };
    });
    last = { ...outer, ...content };
    expect(Math.abs(last.frame - last.content)).toBeLessThanOrEqual(2);
  }).toPass({ timeout: 10_000 });
  return last!;
}

async function check(page: Page) {
  await page.setViewportSize({ width: 1280, height: 900 });
  const desktop = await fit(page);
  await page.setViewportSize({ width: 375, height: 800 });
  const phone = await fit(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  const again = await fit(page);

  for (const [f, width] of [[desktop, 1280], [phone, 375], [again, 1280]] as const) {
    // As wide as the page, no inner scrollbar, nothing left over underneath.
    expect(Math.abs(f.frameWidth - f.pageWidth)).toBeLessThanOrEqual(1);
    expect(f.frameWidth).toBeLessThanOrEqual(width);
    expect(f.scroll).toBe(false);
    expect(f.gap).toBeLessThanOrEqual(1);
  }
  // Stacked on a phone, so taller there; back to the same height on the computer.
  expect(phone.frame).toBeGreaterThan(desktop.frame + 40);
  expect(Math.abs(again.frame - desktop.frame)).toBeLessThanOrEqual(2);
}

test("a custom code section fits its content on a computer, a 375 px phone and back, on the live page and in the draft preview", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "CodeResize");
  const pageId = await newPage(page, subAccountId, "code-resize-watch");
  const content = {
    theme: { primaryColor: "#2563eb", style: "light", font: "sans" },
    seo: { title: "Watch page", description: "" },
    sections: [
      { id: "code1", type: "code", html: HEADER },
      { id: "t1", type: "text", heading: "Watch the video", body: "Below the header." },
    ],
  };
  await db`update pages set content = ${db.json(content as never)}, published_content = ${db.json(content as never)}, published_at = now() where id = ${pageId}`;

  const visitor = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await visitor.goto(`/p/${subAccountId}/code-resize-watch`);
  await check(visitor);
  await visitor.close();

  await page.goto(`/preview/${subAccountId}/${pageId}`);
  await check(page);
});
