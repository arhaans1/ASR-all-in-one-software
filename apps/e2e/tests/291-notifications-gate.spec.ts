import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createECDH, randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Notifications are required (docs/COMM-HUB.md): the agency's and client accounts' pages stay behind a full screen
// until this browser has notifications on. Headless Chromium has no push service, so PushManager hands out a
// subscription with real keys and an FCM address (as in 186), and the permission comes from localStorage("e2e-perm")
// so a test can block and unblock it. The e2e server shows the gate only with its cookie (NOTIFICATIONS_GATE=e2e).
const SHOTS = join(process.cwd(), "test-results", "notifications-gate");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`) });

async function fakePush(page: Page) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const fake = {
    endpoint: `https://fcm.googleapis.com/fcm/send/e2e-gate-${randomBytes(6).toString("hex")}`,
    p256dh: ecdh.getPublicKey("base64url"),
    auth: randomBytes(16).toString("base64url"),
  };
  await page.context().grantPermissions(["notifications"]);
  await page.addInitScript((sub) => {
    const perm = () => (localStorage.getItem("e2e-perm") as NotificationPermission | null) ?? "default";
    let current: unknown = null;
    const make = () => ({
      endpoint: sub.endpoint,
      options: { applicationServerKey: null },
      toJSON: () => ({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }),
      unsubscribe: async () => ((current = null), true),
    });
    const pm = window.PushManager?.prototype as unknown as Record<string, unknown> | undefined;
    if (pm) {
      pm.subscribe = async () => (current = make());
      pm.getSubscription = async () => current;
    }
    Object.defineProperty(Notification, "permission", { get: perm });
    Notification.requestPermission = async () => {
      // "e2e-quiet": the browser never shows its question (the promise never settles).
      if (localStorage.getItem("e2e-quiet")) return new Promise<NotificationPermission>(() => undefined);
      localStorage.setItem("e2e-perm", "granted");
      return "granted";
    };
  }, fake);
  return fake;
}

async function gateOn(page: Page) {
  await page.context().addCookies([{ name: "asr-e2e-notifications-gate", value: "on", url: new URL(page.url()).origin }]);
}

test("notifications gate: two taps turn notifications on and the account opens; nothing gets past it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fake = await fakePush(page);
  const { subAccountId } = await newWorkspace(page, "Gate");
  await gateOn(page);

  await page.goto(`/s/${subAccountId}/contacts`);
  const gate = page.locator("[data-notifications-gate]");
  await expect(gate).toHaveAttribute("data-notifications-gate", "ask");
  await expect(gate.getByRole("heading", { name: "Turn on notifications" })).toBeVisible();
  // No close button, and Escape doesn't let anyone past.
  await expect(gate.getByRole("button")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(gate).toBeVisible();
  await shot(page, "01-gate-ask");

  await gate.getByTestId("gate-turn-on").click();
  await expect(gate).toBeHidden();
  await expect.poll(async () => (await db`select 1 from public.push_subscriptions where endpoint = ${fake.endpoint}`).length).toBe(1);
  await expect(page.getByRole("heading", { name: "Contacts", level: 1 })).toBeVisible();

  // Allowed already: later pages open straight away.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Contacts", level: 1 })).toBeVisible();
  await expect(gate).toHaveCount(0);
});

test("notifications gate: blocked shows the unblock steps, and Check again lets the person in once allowed", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const fake = await fakePush(page);
  const { agencyId } = await newWorkspace(page, "GateBlocked");
  await gateOn(page);
  await page.evaluate(() => localStorage.setItem("e2e-perm", "denied"));

  await page.goto(`/agency/${agencyId}`);
  const gate = page.locator("[data-notifications-gate]");
  await expect(gate).toHaveAttribute("data-notifications-gate", "denied");
  await expect(gate).toContainText("Notifications are blocked for this app");
  await expect(gate.getByTestId("gate-unblock-steps")).toContainText("Set Notifications to Allow.");
  await shot(page, "02-gate-blocked");

  // Still blocked: Check again reloads and the gate stays.
  await gate.getByTestId("gate-check-again").click();
  await expect(gate).toHaveAttribute("data-notifications-gate", "denied");

  // Allowed in the browser's settings: Check again subscribes this device and the agency opens.
  await page.evaluate(() => localStorage.setItem("e2e-perm", "granted"));
  await gate.getByTestId("gate-check-again").click();
  await expect(gate).toBeHidden();
  await expect.poll(async () => (await db`select 1 from public.push_subscriptions where endpoint = ${fake.endpoint}`).length).toBe(1);
});

test("notifications gate: a browser that never asks gets the steps after 10 seconds, and Check again lets the person in", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const fake = await fakePush(page);
  const { subAccountId } = await newWorkspace(page, "GateQuiet");
  await gateOn(page);
  await page.evaluate(() => localStorage.setItem("e2e-quiet", "1"));

  await page.goto(`/s/${subAccountId}/contacts`);
  const gate = page.locator("[data-notifications-gate]");
  await gate.getByTestId("gate-turn-on").click();
  // No spinner forever: after the wait, the steps and Check again.
  await expect(gate).toHaveAttribute("data-notifications-gate", "quiet", { timeout: 15_000 });
  await expect(gate).toContainText("Your browser didn't ask");
  await expect(gate.getByTestId("gate-unblock-steps")).toBeVisible();
  await expect(gate.getByTestId("gate-ask-again")).toBeVisible();
  await shot(page, "03-gate-quiet");

  // Still not allowed: Check again says so and stays.
  await gate.getByTestId("gate-check-again").click();
  await expect(gate.getByRole("alert")).toContainText("still aren't allowed");
  await expect(gate).toHaveAttribute("data-notifications-gate", "quiet");

  // Allowed in the site settings: Check again lets them in.
  await page.evaluate(() => localStorage.setItem("e2e-perm", "granted"));
  await gate.getByTestId("gate-check-again").click();
  await expect(gate).toBeHidden();
  await expect.poll(async () => (await db`select 1 from public.push_subscriptions where endpoint = ${fake.endpoint}`).length).toBe(1);
});

test("notifications gate: never in the phone app, also when the server didn't see it's the app and after coming back to it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { subAccountId } = await newWorkspace(page, "GatePhoneApp");
  await gateOn(page);
  // An Android WebView: no Web Push. The request keeps the browser's own user agent, so the server sends the gate.
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, "PushManager");
    Reflect.deleteProperty(window, "Notification");
    if (localStorage.getItem("e2e-app")) Object.assign(window, { Capacitor: { isNativePlatform: () => true, Plugins: {} } });
  });
  const gate = page.locator("[data-notifications-gate]");

  // The same page in an in-app browser: still stopped.
  await page.goto(`/s/${subAccountId}/contacts`);
  await expect(gate).toHaveAttribute("data-notifications-gate", "unsupported");

  // In the app it isn't, and coming back to it (a call ended) changes nothing.
  await page.evaluate(() => localStorage.setItem("e2e-app", "1"));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Contacts", level: 1 })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await expect(gate).toHaveCount(0);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForTimeout(500);
  await expect(gate).toHaveCount(0);
});
