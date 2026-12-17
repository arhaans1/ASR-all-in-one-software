import { devices, expect, request, test, type Page } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

/**
 * The member portal installs as the business's own app (docs/COURSES.md "Install the portal as an app"): its manifest
 * opens on the portal with the business's name, its service worker is scoped to the portal only (never the team app),
 * on the app's address and on the account's portal domain; "Install app" in the portal's account menu and My account uses
 * the browser's prompt, shows Share → Add to Home Screen on iPhone, and "App installed" once it runs as the app.
 */
const fakePrompt = (page: Page) =>
  page.evaluate(() => {
    const e = new Event("beforeinstallprompt", { cancelable: true }) as Event & Record<string, unknown>;
    e.prompt = async () => void ((window as unknown as { __prompted: number }).__prompted = 1);
    e.userChoice = Promise.resolve({ outcome: "accepted" });
    window.dispatchEvent(e);
  });

test("portal Install app: the portal's own manifest and service worker, prompt, iPhone steps and App installed", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { subAccountId } = await newWorkspace(page, "PwaPortal");
  const business = "PwaPortal Clinic";
  const base = `/learn/${subAccountId}`;

  // The manifest installs the portal only, in the business's name, never the team app or the platform.
  const manifest = await (await page.request.get(`${base}/app.webmanifest`)).json();
  expect(manifest).toMatchObject({ name: business, start_url: base, scope: base, id: base, display: "standalone" });
  expect(JSON.stringify(manifest)).not.toMatch(/ASR/);
  // Its service worker: the portal's own (no push, no team offline page), allowed only the portal as its scope.
  const sw = await page.request.get(`${base}/portal-sw.js`, { maxRedirects: 0 });
  expect(sw.status()).toBe(200);
  expect(sw.headers()["content-type"]).toContain("javascript");
  expect(sw.headers()["service-worker-allowed"]).toBe(base);
  const script = await sw.text();
  expect(script).toContain("You\\'re offline");
  expect(script).not.toMatch(/push|offline\.html|caches\./);

  // A member who bought a course.
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Yoga basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;
  const email = `${unique("meera")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Meera Iyer");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // Chrome on a computer: the portal's service worker takes the portal as its scope, and no other worker registers.
  const member = await browser.newPage();
  await studentSignIn(member, subAccountId, email);
  const origin = new URL(member.url()).origin;
  const regs = await member.evaluate(async () => {
    await navigator.serviceWorker.ready;
    return (await navigator.serviceWorker.getRegistrations()).map((r) => ({ scope: r.scope, script: r.active?.scriptURL ?? "" }));
  });
  expect(regs).toEqual([{ scope: `${origin}${base}`, script: `${origin}${base}/portal-sw.js` }]);
  await expect(member.locator('link[rel="manifest"]')).toHaveAttribute("href", `${base}/app.webmanifest`);

  // No prompt from the browser (headless): Install app in the account menu shows the steps, in the business's name.
  await member.getByRole("button", { name: "Account menu" }).click();
  await member.getByRole("menuitem", { name: "Install app" }).click();
  const dialog = member.getByRole("dialog", { name: "Install the app" });
  await expect(dialog.getByTestId("install-browser-steps")).toBeVisible();
  await expect(dialog).toContainText(`Install ${business} on this device`);
  await expect(dialog).not.toContainText("ASR");
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(dialog).toHaveCount(0);

  // Chrome offers to install: the button shows the browser's own prompt; accepted → the button goes away.
  await fakePrompt(member);
  await member.getByRole("button", { name: "Account menu" }).click();
  await member.getByRole("menuitem", { name: "Install app" }).click();
  await expect.poll(() => member.evaluate(() => (window as unknown as { __prompted?: number }).__prompted)).toBe(1);
  await expect(member.getByRole("dialog", { name: "Install the app" })).toHaveCount(0);
  await member.getByRole("button", { name: "Account menu" }).click();
  await expect(member.getByRole("menuitem", { name: "My profile" })).toBeVisible();
  await expect(member.getByRole("menuitem", { name: "Install app" })).toHaveCount(0);
  await member.keyboard.press("Escape");

  // My account has it too (a fresh page: not installed yet in this browser's eyes).
  await member.goto(`${base}/account`);
  await expect(member.getByRole("heading", { name: "App", exact: true })).toBeVisible();
  await member.getByRole("region", { name: "App", exact: true }).getByRole("button", { name: "Install app" }).click();
  await expect(member.getByRole("dialog", { name: "Install the app" }).getByTestId("install-browser-steps")).toBeVisible();
  await member.keyboard.press("Escape");
  await member.close();

  // iPhone: Share → Add to Home Screen, from the account menu, fitting the phone's width.
  const { defaultBrowserType: _ignored, ...iPhone } = devices["iPhone 13"];
  const baseURL = test.info().project.use.baseURL;
  const iphone = await browser.newContext({ ...iPhone, baseURL });
  const phone = await iphone.newPage();
  await studentSignIn(phone, subAccountId, email);
  await phone.getByRole("button", { name: "Account menu" }).click();
  await phone.getByRole("menuitem", { name: "Install app" }).click();
  const steps = phone.getByRole("dialog", { name: "Install the app" }).getByTestId("install-ios-steps");
  await expect(steps).toBeVisible();
  await expect(steps).toContainText("Add to Home Screen");
  await expect(steps).toContainText(`Open ${business} from its icon`);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await iphone.close();

  // Opened from the Home Screen (standalone): no Install app, "App installed" in My account.
  const app = await browser.newContext({ ...iPhone, baseURL });
  await app.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q: string) => (q.includes("display-mode: standalone") ? ({ ...real(q), matches: true, media: q, addEventListener() {}, removeEventListener() {} } as MediaQueryList) : real(q));
    Object.defineProperty(navigator, "standalone", { value: true });
  });
  const installed = await app.newPage();
  await studentSignIn(installed, subAccountId, email);
  await expect(installed.getByRole("link", { name: "Courses", exact: true }).filter({ visible: true }).first()).toBeVisible();
  await installed.getByRole("button", { name: "Account menu" }).click();
  await expect(installed.getByRole("menuitem", { name: "My profile" })).toBeVisible();
  await expect(installed.getByRole("menuitem", { name: "Install app" })).toHaveCount(0);
  await installed.keyboard.press("Escape");
  await installed.goto(`${base}/account`);
  await expect(installed.getByTestId("portal-app-installed")).toHaveText("App installed");
  await app.close();
});

test("portal Install app on the account's portal domain: the app is the whole domain", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "PwaDomain");
  const host = `${unique("app")}.e2e-portal.test`;
  await page.goto(`/s/${subAccountId}/learning/domain`);
  await page.getByLabel("Domain").fill(host);
  await page.getByRole("button", { name: "Connect domain" }).click();
  await expect(page.getByText(`${host} added. Now add the DNS record shown.`)).toBeVisible();
  // The check would mark it live once DNS is in place; here it's marked by hand.
  await db`update domains set status = 'active' where hostname = ${host}`;

  const visitor = await request.newContext({ baseURL: new URL(page.url()).origin });
  const visit = (path: string) => visitor.get(path, { headers: { "x-forwarded-host": host }, maxRedirects: 0 });
  const m = await visit("/app.webmanifest");
  expect(m.status()).toBe(200);
  expect(await m.json()).toMatchObject({ name: "PwaDomain Clinic", start_url: "/", scope: "/", id: "/" });
  // The domain's /portal-sw.js is the portal's worker, allowed the whole domain; never the team app's /sw.js.
  const sw = await visit("/portal-sw.js");
  expect(sw.status()).toBe(200);
  expect(sw.headers()["service-worker-allowed"]).toBe("/");
  expect(await sw.text()).not.toMatch(/push|offline\.html/);
  await visitor.dispose();
});
