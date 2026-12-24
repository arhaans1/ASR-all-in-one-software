import { expect, test, type Browser } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

/**
 * The ASR CRM phone app (docs/MOBILE-APP.md) is the web app in a native shell: here a browser with the app's user agent
 * and a stand-in for Capacitor's bridge. In the iPhone app no ASR or client plan may be priced, sold or linked to
 * (App Review Guideline 3.1.1); the token is saved while signed in and removed on signing out.
 */
const TOKEN = "ab".repeat(32);

async function phone(browser: Browser, platform: "ios" | "android", storageState?: Awaited<ReturnType<import("@playwright/test").BrowserContext["storageState"]>>) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent: `Mozilla/5.0 (${platform === "ios" ? "iPhone; CPU iPhone OS 18_0 like Mac OS X" : "Linux; Android 15"}) AppleWebKit/605.1.15 Mobile ASRCRMApp/${platform}`,
    ...(storageState ? { storageState } : {}),
  });
  await context.addInitScript(
    ({ platform, token }) => {
      const listeners: Record<string, ((e: unknown) => void)[]> = {};
      const on = (name: string) => ({
        addListener: (event: string, fn: (e: unknown) => void) => {
          (listeners[`${name}.${event}`] ??= []).push(fn);
          return Promise.resolve({ remove: () => Promise.resolve() });
        },
      });
      const fire = (key: string, e: unknown) => (listeners[key] ?? []).forEach((fn) => fn(e));
      Object.assign(window, {
        __fire: fire,
        Capacitor: {
          isNativePlatform: () => true,
          getPlatform: () => platform,
          Plugins: {
            PushNotifications: {
              ...on("push"),
              checkPermissions: () => Promise.resolve({ receive: "granted" }),
              requestPermissions: () => Promise.resolve({ receive: "granted" }),
              register: () => (setTimeout(() => fire("push.registration", { value: token }), 50), Promise.resolve()),
              unregister: () => Promise.resolve(),
              removeAllDeliveredNotifications: () => Promise.resolve(),
            },
            App: { ...on("app"), getInfo: () => Promise.resolve({ version: "1.0", build: "1" }), exitApp: () => Promise.resolve() },
          },
        },
      });
    },
    { platform, token: TOKEN },
  );
  return { context, page: await context.newPage() };
}

test("phone app: the iPhone app sells no plans, Android does; the push token is saved, a tap opens its screen, signing out removes it", async ({ page, browser }) => {
  const { email, agencyId, subAccountId } = await newWorkspace(page, unique("Phone"));
  const usage = `/agency/${agencyId}/usage`;
  // The browser: the plans are there.
  await page.goto(usage);
  await expect(page.getByRole("button", { name: "Upgrade to Starter" })).toBeVisible();
  const state = await page.context().storageState();
  const tokens = () => db<{ platform: string; push_provider: string; token: string }[]>`
    select t.platform, t.push_provider, t.token from device_push_tokens t join auth.users u on u.id = t.user_id where lower(u.email) = ${email.toLowerCase()} and t.disabled_at is null`;

  const android = await phone(browser, "android", state);
  await android.page.goto(usage);
  await expect(android.page.getByRole("button", { name: "Upgrade to Starter" })).toBeVisible();
  await android.context.close();
  await db`delete from device_push_tokens where token = ${TOKEN}`;

  const ios = await phone(browser, "ios", state);
  await ios.page.goto(usage);
  await expect(ios.page.getByRole("heading", { name: /usage/i }).first()).toBeVisible();
  await expect(ios.page.getByRole("button", { name: /upgrade|trial|change plan|pay now/i })).toHaveCount(0);
  await expect(ios.page.getByRole("link", { name: /upgrade|change plan|pay now/i })).toHaveCount(0);
  await expect(ios.page.locator("main")).not.toContainText(/₹\s?[\d,]+ \/ month/);

  // The token Apple gave the app is saved for the person, as APNs.
  await expect.poll(tokens).toEqual([{ platform: "ios", push_provider: "apns", token: TOKEN }]);

  // A tapped notification opens its own screen; an address outside the app is ignored.
  const tap = (url: string) => ios.page.evaluate((u) => (window as unknown as { __fire: (k: string, e: unknown) => void }).__fire("push.pushNotificationActionPerformed", { actionId: "tap", notification: { data: { url: u } } }), url);
  await tap("https://evil.example/x");
  await tap(`/s/${subAccountId}/contacts`);
  await ios.page.waitForURL(new RegExp(`/s/${subAccountId}/contacts`));

  // What a business sells to its own customers stays.
  await ios.page.goto(`/s/${subAccountId}/payments`);
  await expect(ios.page.getByRole("button", { name: /product/i }).first()).toBeVisible();

  // Signing out takes the phone off the list, also while the page is still saving its token (each page load does).
  await ios.page.route("**/api/push/native", async (route) => {
    await new Promise((done) => setTimeout(done, 800));
    await route.continue();
  });
  const saving = ios.page.waitForRequest("**/api/push/native");
  await ios.page.goto(`/s/${subAccountId}/contacts`);
  await saving;
  await ios.page.evaluate(() => {
    const form = Object.assign(document.createElement("form"), { method: "post", action: "/auth/signout" });
    document.body.append(form);
    form.requestSubmit();
  });
  await ios.page.waitForURL(/\/login/);
  await expect.poll(tokens).toEqual([]);

  // Sign in: codes and passwords, no Google button and no emailed link.
  await ios.page.goto("/login");
  await expect(ios.page.getByRole("button", { name: "Email me a code" })).toBeVisible();
  await expect(ios.page.getByText("Continue with Google")).toHaveCount(0);
  await expect(ios.page.getByText("Send a sign-in link")).toHaveCount(0);
  await ios.context.close();
});
