import { expect, test } from "@playwright/test";
import { createECDH, randomBytes } from "node:crypto";
import { db, newWorkspace, sentTo } from "./helpers";

// Your account → Notifications: turn push on in this browser, send a test (to the FCM mock), remove the device, turn
// it off. Headless Chromium can't reach a real push service, so the browser's PushManager is replaced by one that
// hands out a subscription with real keys (the server encrypts for them) and an FCM address (the mock answers).
test("turn notifications on, send a test, remove the device", async ({ page, context }) => {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const fake = {
    endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${randomBytes(6).toString("hex")}`,
    p256dh: ecdh.getPublicKey("base64url"),
    auth: randomBytes(16).toString("base64url"),
  };
  await context.grantPermissions(["notifications"]);
  await page.addInitScript((sub) => {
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
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
    Notification.requestPermission = async () => "granted";
  }, fake);

  await newWorkspace(page, "Push");
  await page.goto("/account/notifications");
  await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
  await expect(page.getByTestId("push-devices")).toContainText("No devices yet.");

  await page.getByTestId("push-on").click();
  await expect(page.getByTestId("push-card").getByText("On for this device.")).toBeVisible();
  const device = page.getByTestId("push-device");
  await expect(device).toHaveCount(1);
  await expect(device).toContainText(/Chrome on |Chrome/);
  expect(await db`select 1 from public.push_subscriptions where endpoint = ${fake.endpoint}`).toHaveLength(1);

  const before = (await sentTo("fcm")).length;
  await page.getByRole("button", { name: "Send a test" }).click();
  await expect(page.getByText("Test sent. It should appear in a few seconds.")).toBeVisible();
  const pushes = (await sentTo("fcm")).slice(before);
  expect(pushes.map((p) => p.path)).toEqual([new URL(fake.endpoint).pathname]);

  page.once("dialog", (d) => d.accept());
  await device.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByTestId("push-devices")).toContainText("No devices yet.");
  expect(await db`select 1 from public.push_subscriptions where endpoint = ${fake.endpoint}`).toHaveLength(0);
});

test("My profile links to Notifications", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "PushMenu");
  await page.goto(`/s/${subAccountId}`);
  await page.getByRole("button", { name: /PushMenu Owner/ }).first().click();
  await page.getByRole("menuitem", { name: "My profile" }).click();
  await expect(page).toHaveURL(/\/account$/);
  await page.getByRole("navigation", { name: "My profile" }).getByRole("link", { name: "Notifications" }).click();
  await expect(page).toHaveURL(/\/account\/notifications$/);
});
