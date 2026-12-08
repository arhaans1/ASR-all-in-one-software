import { devices, expect, test, type Page } from "@playwright/test";
import { newWorkspace } from "./helpers";

/**
 * "Install app" in the user menu: a real PWA (manifest, icons, service worker with an offline screen), the browser's
 * own install prompt on Chrome / Edge / Android, Share → Add to Home Screen steps on iPhone, and "App installed" when
 * it's running as the installed app.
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

test("Install app: the browser's prompt on Chrome; steps when there's none; offline screen once installed", async ({ page, context }) => {
  const { subAccountId } = await newWorkspace(page, "Pwa");
  await page.goto(`/s/${subAccountId}`);

  // The service worker registers and takes control.
  expect(await page.evaluate(async () => !!(await navigator.serviceWorker.ready).active)).toBe(true);

  // No install prompt from the browser (headless): the item opens the steps for Chrome / Edge.
  await openUserMenu(page, "Pwa");
  await page.getByRole("menuitem", { name: "Install app" }).click();
  const dialog = page.getByRole("dialog", { name: "Install the app" });
  await expect(dialog.getByTestId("install-browser-steps")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toHaveCount(0);

  // Chrome offers to install (beforeinstallprompt): the item shows the browser's own prompt; accepted → "App installed".
  await page.evaluate(() => {
    const e = new Event("beforeinstallprompt", { cancelable: true }) as Event & Record<string, unknown>;
    e.prompt = async () => void ((window as unknown as { __prompted: number }).__prompted = 1);
    e.userChoice = Promise.resolve({ outcome: "accepted" });
    window.dispatchEvent(e);
  });
  await openUserMenu(page, "Pwa");
  await page.getByRole("menuitem", { name: "Install app" }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __prompted?: number }).__prompted)).toBe(1);
  await expect(page.getByRole("dialog", { name: "Install the app" })).toHaveCount(0);
  await openUserMenu(page, "Pwa");
  await expect(page.getByTestId("app-installed")).toHaveText("App installed");
  await expect(page.getByRole("menuitem", { name: "Install app" })).toHaveCount(0);
  await page.keyboard.press("Escape");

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

test("Install app on iPhone: Share → Add to Home Screen steps; running as the app shows App installed", async ({ browser }) => {
  const { defaultBrowserType: _ignored, ...iPhone } = devices["iPhone 13"];
  const baseURL = test.info().project.use.baseURL;
  const iphone = await browser.newContext({ ...iPhone, baseURL });
  const page = await iphone.newPage();
  const { subAccountId } = await newWorkspace(page, "PwaIos");
  await page.goto(`/s/${subAccountId}`);
  await page.getByRole("button", { name: "Open menu" }).click(); // the phone drawer
  await openUserMenu(page, "PwaIos");
  await page.getByRole("menuitem", { name: "Install app" }).click();
  const steps = page.getByRole("dialog", { name: "Install the app" }).getByTestId("install-ios-steps");
  await expect(steps).toBeVisible();
  await expect(steps).toContainText("Share");
  await expect(steps).toContainText("Add to Home Screen");
  // Phone width: the dialog fits, nothing scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await iphone.close();

  // Opened from the Home Screen (standalone): no install item, "App installed" instead.
  const app = await browser.newContext({ ...iPhone, baseURL });
  await app.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q: string) => (q.includes("display-mode: standalone") ? ({ ...real(q), matches: true, media: q, addEventListener() {}, removeEventListener() {} } as MediaQueryList) : real(q));
    Object.defineProperty(navigator, "standalone", { value: true });
  });
  const p2 = await app.newPage();
  const ws = await newWorkspace(p2, "PwaApp");
  await p2.goto(`/s/${ws.subAccountId}`);
  await p2.getByRole("button", { name: "Open menu" }).click();
  await openUserMenu(p2, "PwaApp");
  await expect(p2.getByTestId("app-installed")).toBeVisible();
  await expect(p2.getByRole("menuitem", { name: "Install app" })).toHaveCount(0);
  await app.close();
});
