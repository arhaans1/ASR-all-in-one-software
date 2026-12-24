import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

/**
 * Tapping a notification in the ASR CRM phone app (docs/MOBILE-APP.md "Tapping a notification") opens its own chat: when
 * the tap started the app, also when the page's request reached the server without the app's user agent; when the app was
 * open somewhere else; and when it was already on another topic, thread or chat. The stand-in for Capacitor keeps a tap until the page
 * listens, as the real plugin does.
 */
const UA = "Mozilla/5.0 (Linux; Android 16; SM-S928B; wv) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36";
type Fake = Window & { __tap: (id: string, url: string) => void };
const tap = (page: Page, id: string, url: string) => page.evaluate(([i, u]) => (window as unknown as Fake).__tap(i!, u!), [id, url]);

test("phone app: a tapped notification opens its chat from a cold start, from another page and from another chat", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Taps");
  const chat = `/agency/${agencyId}/chat`;
  await page.goto(`${chat}?c=${subAccountId}`);
  const say = async (where: string, text: string) => {
    const box = page.getByRole("textbox", { name: where });
    await box.fill(text);
    await box.press("Enter");
    await expect(page.getByTestId("comm-messages").getByText(text)).toBeVisible();
  };
  await say("Message #General", "Hello in General");
  await page.getByRole("button", { name: "New topic" }).click();
  await page.getByRole("dialog").getByRole("textbox").fill("Ads");
  await page.getByRole("dialog").getByRole("button", { name: "Add topic" }).click();
  await say("Message #Ads", "Hello in Ads");
  await page.goto(`${chat}?team=internal`);
  await say("Message #General", "Hello team");
  await expect.poll(async () => (await db`select 1 from comm_messages where agency_id = ${agencyId} and body like 'Hello%'`).length).toBe(3);
  const rows = await db<{ id: string; body: string; topic_id: string }[]>`select id, body, topic_id from comm_messages where agency_id = ${agencyId} and body like 'Hello%'`;
  const of = (body: string) => rows.find((r) => r.body === body)!;
  const general = `${chat}?c=${subAccountId}&topic=${of("Hello in General").topic_id}`;
  const ads = `${chat}?c=${subAccountId}&topic=${of("Hello in Ads").topic_id}`;
  const team = `${chat}?team=internal&topic=${of("Hello team").topic_id}`;

  // ── The app starts from a tap: "/" goes to the agency's home, then on to the chat ──
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: `${UA} ASRCRMApp/android`, storageState: await page.context().storageState() });
  await phone.addInitScript((first) => {
    const listeners: Record<string, ((e: unknown) => void)[]> = {};
    const kept: Record<string, unknown[]> = {};
    const fire = (key: string, e: unknown) => {
      if (listeners[key]?.length) listeners[key].forEach((fn) => fn(e));
      else (kept[key] ??= []).push(e);
    };
    const on = (name: string) => ({
      addListener: (event: string, fn: (e: unknown) => void) => {
        const key = `${name}.${event}`;
        (listeners[key] ??= []).push(fn);
        const waiting = kept[key] ?? [];
        delete kept[key];
        setTimeout(() => waiting.forEach((e) => fn(e)), 0);
        return { remove: async () => void (listeners[key] = listeners[key]!.filter((x) => x !== fn)) };
      },
    });
    const __tap = (id: string, url: string) => fire("push.pushNotificationActionPerformed", { actionId: "tap", notification: { id, data: { url, kind: "message", from: "1" } } });
    const ok = async () => ({ receive: "granted" });
    Object.assign(window, {
      __tap,
      Capacitor: { isNativePlatform: () => true, Plugins: { PushNotifications: { ...on("push"), checkPermissions: ok, requestPermissions: ok, register: async () => {} }, App: { ...on("app"), getInfo: async () => ({ version: "1.1", build: "2" }) } } },
    });
    if (!sessionStorage.getItem("started")) {
      sessionStorage.setItem("started", "1");
      __tap("m1", first);
    }
  }, ads);
  const app = await phone.newPage();
  // The page's own user agent stays the app's; the server sees the WebView's.
  await app.route("**/*", (route) => (route.request().resourceType() === "document" ? route.continue({ headers: { ...route.request().headers(), "user-agent": UA } }) : route.fallback()));
  const messages = app.getByTestId("comm-messages");
  await app.goto("/");
  await expect(messages.getByText("Hello in Ads")).toBeVisible();
  expect(new URL(app.url()).pathname + new URL(app.url()).search).toBe(ads);
  // The app's service worker isn't there to come between.
  expect(await app.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);

  // ── Already on this client's chat: another topic, its thread, and back ──
  await tap(app, "m2", general);
  await expect(messages.getByText("Hello in General")).toBeVisible();
  await expect(messages.getByText("Hello in Ads")).toHaveCount(0);
  await expect(app.getByRole("textbox", { name: "Message #General" })).toBeVisible();
  await tap(app, "m3", `${ads}&thread=${of("Hello in Ads").id}`);
  await expect(app.getByRole("complementary", { name: "Thread" })).toContainText("Hello in Ads");
  await tap(app, "m4", ads);
  await expect(app.getByRole("complementary", { name: "Thread" })).toHaveCount(0);
  await expect(messages.getByText("Hello in Ads")).toBeVisible();
  // A topic picked by hand stays, and the notification still switches back after it.
  await app.getByRole("button", { name: /General/ }).first().click();
  await expect(messages.getByText("Hello in General")).toBeVisible();
  await expect.poll(() => new URL(app.url()).search).toBe(new URL(general, "http://x").search);
  await tap(app, "m5", ads);
  await expect(messages.getByText("Hello in Ads")).toBeVisible();

  // ── Another chat, and from another page ──
  await tap(app, "m6", team);
  await expect(messages.getByText("Hello team")).toBeVisible();
  await tap(app, "m7", general);
  await expect(messages.getByText("Hello in General")).toBeVisible();
  await app.goto(`/s/${subAccountId}/contacts`);
  await expect(app.getByRole("heading", { name: "Contacts", level: 1 })).toBeVisible();
  await tap(app, "m8", ads);
  await expect(messages.getByText("Hello in Ads")).toBeVisible();
  await phone.close();
});
