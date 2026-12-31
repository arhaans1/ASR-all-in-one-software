import { expect, test } from "@playwright/test";
import { chatSeed } from "./chat-seed";
import { signInAdded } from "./helpers";

// Back in the Android app closes the "who reacted" panel and stays in the chat; with nothing open it goes back as before,
// or leaves the app when there's no page to go back to (docs/MOBILE-APP.md "Push tokens").
test("phone app: Android's Back closes the reactions panel instead of leaving the chat", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const s = await chatSeed(page, "Backs");
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, userAgent: "Mozilla/5.0 (Linux; Android 16; wv) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36 ASRCRMApp/android" });
  await ctx.addInitScript(() => {
    let heard: ((e: unknown) => void)[] = [];
    const quiet = { addListener: async () => ({ remove: async () => {} }) };
    const app = {
      addListener: async (event: string, fn: (e: unknown) => void) => {
        if (event === "backButton") heard.push(fn);
        return { remove: async () => void (heard = heard.filter((x) => x !== fn)) };
      },
      getInfo: async () => ({ version: "1.1", build: "2" }),
      minimizeApp: async () => void ((window as unknown as { __minimized: boolean }).__minimized = true),
    };
    const denied = async () => ({ receive: "denied" });
    Object.assign(window, {
      __back: (canGoBack: boolean) => (heard.forEach((fn) => fn({ canGoBack })), heard.length),
      Capacitor: { isNativePlatform: () => true, Plugins: { App: app, PushNotifications: { ...quiet, checkPermissions: denied, requestPermissions: denied, register: async () => {} } } },
    });
  });
  const phone = await ctx.newPage();
  const back = (canGoBack = true) => phone.evaluate((c) => (window as unknown as { __back: (c: boolean) => number }).__back(c), canGoBack);
  const minimized = () => phone.evaluate(() => (window as unknown as { __minimized?: boolean }).__minimized === true);
  await signInAdded(phone, "Priya Nair", s.emails.priya);
  await phone.waitForURL(new RegExp(`/s/${s.subAccountId}`));
  await phone.goto(`/s/${s.subAccountId}/contacts`);
  await phone.goto(`/s/${s.subAccountId}/team-chat`);
  const words = phone.getByRole("textbox", { name: "Message #General" });
  if (!(await words.isVisible())) await phone.getByRole("link", { name: /General/ }).first().click();
  const chip = phone.getByTestId("comm-messages").locator("article", { hasText: "Morning Priya" }).first().locator('[data-reaction="👍"]');
  const panel = phone.getByRole("dialog", { name: "Who reacted" });

  // ── The panel is open: Back only closes it, also where Back would leave the app ──
  for (const canGoBack of [true, false]) {
    await chip.tap();
    await expect(panel).toBeVisible();
    const at = phone.url();
    expect(await back(canGoBack)).toBe(1);
    await expect(panel).toHaveCount(0);
    await phone.waitForTimeout(500); // a page change would have begun by now
    expect(phone.url()).toBe(at);
    await expect(chip).toBeVisible();
    expect(await minimized()).toBe(false);
  }

  // ── Nothing open: as before ──
  await back(false);
  expect(await minimized()).toBe(true);
  await back();
  await expect(phone).toHaveURL(/\/contacts/);
  await ctx.close();
});
