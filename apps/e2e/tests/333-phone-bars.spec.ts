import { expect, test, type Page } from "@playwright/test";
import { db, eventually, gotoSettled, newWorkspace, unique } from "./helpers";

// A small Android phone (docs/UI.md "Bottom tabs on phones"): the bottom tabs' labels stay above the phone's navigation
// bar however its size reaches the page, and the Opportunities toolbar wraps instead of cutting off "Add deal".
const BUTTONS = 48; // Android's three-button bar

/** The tabs reach the screen's edge, but nothing to tap is in the lowest `room` px; scrolled to the end, the page stops above them. */
async function clearOf(p: Page, room: number, what: string) {
  for (const to of ["end", "top"]) {
    const seen = await p.evaluate((end) => {
      window.scrollTo(0, end ? document.documentElement.scrollHeight : 0);
      const nav = document.querySelector("[data-bottom-tabs]")!;
      const main = document.querySelector("main")!;
      return {
        edge: Math.round(innerHeight - nav.getBoundingClientRect().bottom),
        under: Math.round(innerHeight - Math.max(...[...nav.children].map((t) => t.getBoundingClientRect().bottom))),
        pageEndsAbove: !end || main.getBoundingClientRect().bottom - parseFloat(getComputedStyle(main).paddingBottom) <= nav.getBoundingClientRect().top,
      };
    }, to === "end");
    expect(seen, `${what}, page at its ${to}`).toEqual({ edge: 0, under: room, pageEndsAbove: true });
  }
}

test("small Android phone: tabs above the navigation bar, Opportunities toolbar not cut off", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const { subAccountId } = await newWorkspace(page, "Bars");
  // "Add deal" needs a contact.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Asha");
  await dialog.getByLabel("Email").fill(`${unique("asha")}@gmail.com`);
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await eventually(async () => (await db`select id from contacts where sub_account_id = ${subAccountId}`)[0], "the contact");

  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  const phone = await ctx.newPage();
  await gotoSettled(phone, `/s/${subAccountId}/opportunities`);
  await expect(phone.getByRole("navigation", { name: "Tabs" })).toBeVisible();
  await expect(phone.locator('meta[name="viewport"]')).toHaveAttribute("content", /viewport-fit=cover/);

  // ── Opportunities toolbar ──
  for (const width of [320, 340, 360, 375, 390]) {
    await phone.setViewportSize({ width, height: 740 });
    for (const name of ["Filters", "Card fields", "Add deal"]) {
      const button = phone.locator("main").getByRole("button", { name, exact: true });
      await expect(button).toBeVisible();
      const box = (await button.boundingBox())!;
      expect(box.x, `${name} at ${width}px`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${name} at ${width}px`).toBeLessThanOrEqual(width);
    }
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `sideways at ${width}px`).toBe(0);
  }
  await phone.setViewportSize({ width: 360, height: 740 });

  // ── The phone's bars ──
  const cdp = await ctx.newCDPSession(phone);
  const insets = (bottom: number, bottomMax: number) => cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom, bottomMax } });
  await clearOf(phone, 0, "no bar over the page");
  await insets(BUTTONS, BUTTONS);
  await clearOf(phone, BUTTONS, "Android's buttons over the page");
  await insets(0, BUTTONS);
  await clearOf(phone, BUTTONS, "Chrome's inset at the top of the page");
  await insets(34, 34);
  await clearOf(phone, 34, "home indicator");
  // The Android app: env() is 0, Capacitor sets the size on <html>.
  await insets(0, 0);
  await phone.evaluate((px) => document.documentElement.style.setProperty("--safe-area-inset-bottom", `${px}px`), BUTTONS);
  await clearOf(phone, BUTTONS, "the Android app");
  await phone.screenshot({ path: "test-results/phone-bars/android-app-360.png" });
  await ctx.close();
});
