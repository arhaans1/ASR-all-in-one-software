import { devices, expect, test, type Page } from "@playwright/test";
import { newWorkspace } from "./helpers";

/**
 * "Install app" in the user menu: a chooser with the phone app's App Store page, and Android (coming soon until Google
 * Play has it). The web app keeps its manifest, icons and service worker with an offline screen.
 */
const openUserMenu = (page: Page, label: string) => page.getByRole("button", { name: new RegExp(`${label} Owner`) }).first().click();

test("PWA files: manifest, icons, service worker and offline page are public", async ({ request }) => {
  const m = await request.get("/app.webmanifest");
  expect(m.status()).toBe(200);
  const manifest = await m.json();
  expect(manifest).toMatchObject({ display: "standalone", start_url: "/", scope: "/" });
  for (const icon of manifest.icons as { src: string }[]) expect((await request.get(icon.src)).status()).toBe(200);
  const sw = await request.get("/sw.js", { maxRedirects: 0 });
  expect(sw.status()).toBe(200);
  expect(sw.headers()["content-type"]).toContain("javascript");
  expect(await sw.text()).toContain("offline.html");
  const offline = await request.get("/offline.html", { maxRedirects: 0 });
  expect(offline.status()).toBe(200);
  expect(await offline.text()).toContain("You're offline");
});

const IOS = "https://apps.apple.com/app/asr-crm/id6851807160";

async function expectChooser(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Install the app" });
  const ios = dialog.getByRole("link", { name: /iOS/ });
  await expect(ios).toHaveAttribute("href", IOS);
  // Until NEXT_PUBLIC_ANDROID_PLAY_STORE_URL is set: shown, and not a link to nowhere.
  const android = dialog.getByRole("button", { name: /Android/ });
  await expect(android).toBeDisabled();
  await expect(android).toContainText("Coming soon");
  await expect(dialog.getByRole("link", { name: /Android/ })).toHaveCount(0);
  return { dialog, ios };
}

test("Install app: choose iOS (the App Store) or Android (coming soon); offline screen from the service worker", async ({ page, context }) => {
  const { subAccountId } = await newWorkspace(page, "Pwa");
  await page.goto(`/s/${subAccountId}`);
  expect(await page.evaluate(async () => !!(await navigator.serviceWorker.ready).active)).toBe(true);

  await openUserMenu(page, "Pwa");
  await page.getByRole("menuitem", { name: "Install app" }).click();
  const { dialog, ios } = await expectChooser(page);
  await context.route("https://apps.apple.com/**", (r) => r.fulfill({ body: "App Store" }));
  const [store] = await Promise.all([context.waitForEvent("page"), ios.click()]);
  await store.waitForURL(IOS);
  await store.close();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // No connection: the app's screens show the offline page (never stale account data).
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await context.setOffline(true);
  try {
    await page.goto(`/s/${subAccountId}/contacts`).catch(() => {});
    await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
});

test("Install app on an iPhone: the same chooser, fitting the screen", async ({ browser }) => {
  const { defaultBrowserType: _ignored, ...iPhone } = devices["iPhone 13"];
  const iphone = await browser.newContext({ ...iPhone, baseURL: test.info().project.use.baseURL });
  const page = await iphone.newPage();
  const { subAccountId } = await newWorkspace(page, "PwaIos");
  await page.goto(`/s/${subAccountId}`);
  await page.getByRole("button", { name: "Open menu" }).click(); // the phone drawer
  await openUserMenu(page, "PwaIos");
  await page.getByRole("menuitem", { name: "Install app" }).click();
  await expectChooser(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await iphone.close();
});
