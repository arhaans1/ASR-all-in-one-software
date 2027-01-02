import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// A Google Play tester's report: Android's Back with "Add contact" open, letters in its Phone box, All pages' cut-off
// search words and the sign-in password's eye (docs/MOBILE-APP.md "Push tokens", "Android's Back button").
test("phone app: Back and X ask before a half-filled contact is lost, phones take no letters, search words fit", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { subAccountId } = await newWorkspace(page, "Tester");
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const made = page.getByRole("dialog");
  await made.getByRole("radio", { name: "Start blank" }).click();
  await made.getByLabel("Page name").fill("Offer");
  await made.getByLabel("Web address").fill("tester-offer");
  await made.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const ctx = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 412, height: 892 }, hasTouch: true, isMobile: true, userAgent: "Mozilla/5.0 (Linux; Android 17; wv) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36 ASRCRMApp/android" });
  await ctx.addInitScript(() => {
    let heard: ((e: unknown) => void)[] = [];
    const app = {
      addListener: async (event: string, fn: (e: unknown) => void) => {
        if (event === "backButton") heard.push(fn);
        return { remove: async () => void (heard = heard.filter((x) => x !== fn)) };
      },
      getInfo: async () => ({ version: "1.1", build: "2" }),
      minimizeApp: async () => {},
    };
    const denied = async () => ({ receive: "denied" });
    Object.assign(window, {
      __back: () => (heard.forEach((fn) => fn({ canGoBack: true })), heard.length),
      Capacitor: { isNativePlatform: () => true, Plugins: { App: app, PushNotifications: { addListener: async () => ({ remove: async () => {} }), checkPermissions: denied, requestPermissions: denied, register: async () => {} } } },
    });
  });
  const phone = await ctx.newPage();
  const back = () => phone.evaluate(() => (window as unknown as { __back: () => number }).__back());

  await phone.goto(`/s/${subAccountId}/pages`);
  await phone.goto(`/s/${subAccountId}/contacts`);
  const form = phone.getByRole("dialog", { name: "Add contact" });
  const ask = phone.getByRole("dialog", { name: "Discard this contact?" });
  const open = async () => {
    await phone.getByRole("button", { name: "Add contact" }).first().click();
    await expect(form).toBeVisible();
  };

  // ── Nothing filled in: Back only closes the form ──
  await open();
  expect(await back()).toBe(1);
  await expect(form).toHaveCount(0);
  await phone.waitForTimeout(500); // a page change would have begun by now
  await expect(phone).toHaveURL(/\/contacts$/);

  // ── Filled in: Back asks; Back again, or Keep editing, keeps it ──
  await open();
  await form.getByLabel("First name").fill("Half");
  await back();
  await expect(ask).toBeVisible();
  await back();
  await expect(ask).toHaveCount(0);
  await expect(form.getByLabel("First name")).toHaveValue("Half");
  await form.getByRole("button", { name: "Close" }).click();
  await ask.getByRole("button", { name: "Keep editing" }).click();
  await expect(form.getByLabel("First name")).toHaveValue("Half");
  await back();
  await ask.getByRole("button", { name: "Discard" }).click();
  await expect(form).toHaveCount(0);
  await expect(phone).toHaveURL(/\/contacts$/);

  // ── Letters in Phone ──
  await open();
  await form.getByLabel("First name").fill("Lettered");
  await form.getByLabel("Phone").fill("xyzphone");
  await form.getByRole("button", { name: "Add contact" }).click();
  await expect(form.getByRole("alert")).toContainText("Enter a valid phone number");
  expect((await db`select count(*)::int n from contacts where sub_account_id = ${subAccountId} and first_name = 'Lettered'`)[0]!.n).toBe(0);
  await form.getByLabel("Phone").fill("+91 98100 45454");
  await form.getByRole("button", { name: "Add contact" }).click();
  await expect(form).toHaveCount(0);
  await expect(ask).toHaveCount(0);
  const [saved] = await db`select id, phone from contacts where sub_account_id = ${subAccountId} and first_name = 'Lettered'`;
  expect(saved!.phone).toBe("+919810045454");

  // ── Nothing open: Back goes one page back ──
  await back();
  await expect(phone).toHaveURL(/\/pages$/);
  const search = phone.getByLabel("Search pages");
  await expect(search).toHaveAttribute("placeholder", "Search pages");
  await ctx.close();
});

test("sign-in page: the eye shows and hides the password", async ({ page }) => {
  await page.goto("/login?method=password");
  const password = page.getByLabel("Password");
  await password.fill("e2e-password-1");
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await expect(password).toHaveValue("e2e-password-1");
  await page.getByRole("button", { name: "Hide password" }).click();
  await expect(password).toHaveAttribute("type", "password");
});
