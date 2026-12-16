import { expect, test, type Frame, type Page } from "@playwright/test";
import { db, newWorkspace, nextDay } from "./helpers";

// docs/FUNNELS.md "Same as the builder", "Booking calendar look", "Element CSS": whatever the builder shows, the live
// page and previews show. A page still stored as v1 (sections only, the way MCP update_section / set_page_look leave it)
// used to lose its custom CSS on the live page and in previews; the booking calendar's time list used the browser's grey
// scrollbar. Checked on a computer and a 390 px phone, in a dark theme with the browser in dark mode.

// Playwright starts Chromium with --hide-scrollbars (every scrollbar 0 px wide); these tests measure scrollbars, so the
// browser here draws them as a visitor's does.
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"], ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}) } });

async function newCalendar(page: Page, subAccountId: string) {
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Strategy call");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  return /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

async function newPage(page: Page, subAccountId: string, name: string, slug: string) {
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill(name);
  await dialog.getByLabel("Web address").fill(slug);
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  return /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

/** Stores the page's content as its draft and as live (what Publish does). */
async function storeLive(pageId: string, content: unknown) {
  await db`update pages set content = ${db.json(content as never)}, published_content = ${db.json(content as never)}, published_at = now() where id = ${pageId}`;
}

/** Picks a day with a full list of times (late in the day, today may have only a few left), so the list scrolls. */
async function fullDay(page: Page) {
  await page.locator(".asr-bk-slot").first().waitFor();
  for (let i = 0; i < 10 && (await page.locator(".asr-bk-slot").count()) < 8; i++) await nextDay(page);
}

type Probe = { custom: string; accent: string; thumbHover: string; slotRadius: string | null; letterSpacing: string | null; scrollbar: number | null; wide: boolean };

/** What the booking calendar looks like here: the custom CSS on the page, its variables, the time buttons and the time list's scrollbar. */
async function probe(where: Page | Frame): Promise<Probe> {
  await where.locator(".asr-bk-slot").first().waitFor();
  return where.evaluate(() => {
    const times = document.querySelector<HTMLElement>(".asr-bk-times")!;
    const slot = document.querySelector<HTMLElement>(".asr-bk-slot")!;
    const cs = getComputedStyle(times);
    return {
      custom: document.querySelector("style[data-custom-css]")?.textContent ?? "",
      accent: cs.getPropertyValue("--bp").trim(),
      thumbHover: cs.getPropertyValue("--bk-sb-thumb-h").trim(),
      slotRadius: getComputedStyle(slot).borderTopLeftRadius,
      letterSpacing: getComputedStyle(slot).letterSpacing,
      // The list scrolls on wide screens: the scrollbar's width is what the list loses to it.
      scrollbar: times.scrollHeight > times.clientHeight ? times.offsetWidth - times.clientWidth : null,
      wide: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  });
}

const SCROLLBAR_CSS = ".asr-bk-times::-webkit-scrollbar{width:4px}.asr-bk-times::-webkit-scrollbar-track{background:transparent}.asr-bk-times::-webkit-scrollbar-thumb{background:#b2f64d55;border-radius:999px}";

test("a v1 page's custom CSS and a booking block's look show the same in the builder, previews and the live page, on a computer and a phone, in dark mode", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "CssParity");
  const calendarId = await newCalendar(page, subAccountId);
  const pageId = await newPage(page, subAccountId, "Strategy call booking", "css-parity-book");
  // Stored as v1: sections only, no tree.
  await storeLive(pageId, {
    theme: { primaryColor: "#b2f64d", style: "dark", font: "sans" },
    seo: { title: "Strategy call booking", description: "" },
    sections: [{ id: "bk1", type: "booking", heading: "Pick a time", subheading: null, calendarId, look: { scrollbarThumbHover: "#ffffff", slotRadius: 4 } }],
    customCss: SCROLLBAR_CSS,
  });

  const expectStyled = (p: Probe, where: string) => {
    expect(p.custom, where).toBe(SCROLLBAR_CSS);
    expect(p.accent, where).toBe("#b2f64d");
    expect(p.thumbHover, where).toBe("#ffffff");
    expect(p.slotRadius, where).toBe("4px");
    expect(p.wide, where).toBe(false);
  };

  // The live page on a computer: the custom CSS's 4 px scrollbar on the time list (not the browser's 15 px grey one).
  const computer = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" });
  await computer.goto(`/p/${subAccountId}/css-parity-book`);
  await expect(computer.getByRole("heading", { name: "Pick a time" })).toBeVisible();
  await expect(computer.locator(".n-bk1")).toHaveCount(1);
  await fullDay(computer);
  const live = await probe(computer);
  expectStyled(live, "live, computer");
  expect(live.scrollbar, "live, computer: the time list scrolls with the custom scrollbar").toBe(4);
  await computer.close();

  // On a phone the times are a grid (no scrolling list), styled the same.
  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  await phone.goto(`/p/${subAccountId}/css-parity-book`);
  await expect(phone.getByRole("heading", { name: "Pick a time" })).toBeVisible();
  expectStyled(await probe(phone), "live, phone");
  await phone.close();

  // The signed-in preview and the builder's canvas draw the same.
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/preview/${subAccountId}/${pageId}`);
  await expect(page.getByRole("heading", { name: "Pick a time" })).toBeVisible();
  await fullDay(page);
  const preview = await probe(page);
  expectStyled(preview, "preview");
  expect(preview.scrollbar, "preview").toBe(4);

  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const frame = (await page.locator('iframe[title="Page canvas"]').elementHandle())!;
  const canvas = (await frame.contentFrame())!;
  await expect(canvas.locator(".n-bk1")).toBeVisible();
  expectStyled(await probe(canvas), "builder canvas");
});

test("every booking calendar has a thin scrollbar by default, and a part's own CSS shows on the live page as in the builder", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "BookingDefault");
  const calendarId = await newCalendar(page, subAccountId);
  const pageId = await newPage(page, subAccountId, "Default booking", "css-default-book");
  await storeLive(pageId, {
    version: 2,
    theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
    seo: { title: "Default booking", description: "" },
    // No `sections` beside the tree: sections given there are edits a v1 tool made, and an empty list would remove the block.
    root: [{ id: "bk2", type: "booking", props: { heading: "Book now", subheading: null, calendarId }, css: "& .asr-bk-slot { letter-spacing: 2px }" }],
  });
  for (const colorScheme of ["light", "dark"] as const) {
    const visitor = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme });
    await visitor.goto(`/p/${subAccountId}/css-default-book`);
    await expect(visitor.getByRole("heading", { name: "Book now" })).toBeVisible();
    await fullDay(visitor);
    const p = await probe(visitor);
    expect(p.scrollbar, `${colorScheme}: the default scrollbar is 6 px, not the browser's`).toBe(6);
    expect(p.accent).toBe("#4f46e5");
    expect(p.letterSpacing).toBe("2px");
    await visitor.close();
  }
  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = (await (await page.locator('iframe[title="Page canvas"]').elementHandle())!.contentFrame())!;
  await expect(canvas.locator(".n-bk2")).toBeVisible();
  expect((await probe(canvas)).letterSpacing).toBe("2px");
});

test("the paid VSL watch page's countdown line can be hidden with custom CSS, reworded or turned off", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "VslLine");
  const pageId = await newPage(page, subAccountId, "Watch page", "css-vsl-watch");
  const watch = (extra: Record<string, unknown>, customCss?: string) => ({
    theme: { primaryColor: "#b2f64d", style: "dark", font: "sans" },
    seo: { title: "Watch page", description: "" },
    sections: [{ id: "w1", type: "vsl_watch", heading: "Watch first", subheading: null, videoUrl: "", unlockMinutes: 5, ctaLabel: "Book your call", ctaHref: "#", unlockTag: null, lockedText: null, ...extra }],
    ...(customCss ? { customCss } : {}),
  });
  const line = page.locator(".asr-vsl-countdown");

  await storeLive(pageId, watch({}));
  await page.goto(`/preview/${subAccountId}/${pageId}`);
  await expect(line).toHaveText("Keep watching: the button to book your call appears in 5:00.");

  await storeLive(pageId, watch({}, ".asr-vsl-countdown{display:none}"));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Watch first" })).toBeVisible();
  await expect(line).toHaveCount(1);
  await expect(line).toBeHidden();

  await storeLive(pageId, watch({ unlockNote: "Your call button unlocks in {time}" }));
  await page.reload();
  await expect(line).toHaveText("Your call button unlocks in 5:00");

  await storeLive(pageId, watch({ unlockNote: "" }));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Watch first" })).toBeVisible();
  await expect(line).toHaveCount(0);
});
