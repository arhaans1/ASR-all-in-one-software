import { createDecipheriv, createECDH, createHmac, randomBytes } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { db, newWorkspace, sentTo, signUp, unique, uniquePhone } from "./helpers";

// Chat and DM pushes (docs/COMM-HUB.md "Push"): sent the moment a message is posted (no tick runs in these tests), with
// high urgency, to every device of the person, even while they have that very chat open on another device. Each push
// carries its topic, and the service worker skips showing it only on a device that has a visible, focused window on
// that topic.

const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();

/** A phone: push keys saved for the person, and a way to read what was sent to it (RFC 8291). */
async function phoneFor(userId: string) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${randomBytes(6).toString("hex")}`;
  await db`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (${userId}, ${endpoint}, ${ecdh.getPublicKey("base64url")}, ${auth.toString("base64url")})`;
  const decrypt = (b64: string) => {
    const body = Buffer.from(b64, "base64");
    const salt = body.subarray(0, 16);
    const idLen = body[20]!;
    const asPublic = body.subarray(21, 21 + idLen);
    const ikm = hmac(hmac(auth, ecdh.computeSecret(asPublic)), Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), asPublic, Buffer.from([1])]));
    const prk = hmac(salt, ikm);
    const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
    const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
    const data = body.subarray(21 + idLen);
    const d = createDecipheriv("aes-128-gcm", cek, nonce);
    d.setAuthTag(data.subarray(data.length - 16));
    const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
    return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString()) as { title: string; body: string; link: string; tag: string; topic?: string };
  };
  const pushes = async () =>
    (await sentTo("fcm")).filter((r) => r.path === new URL(endpoint).pathname).map((r) => ({ urgency: r.urgency, ...decrypt(r.bytes!) }));
  return { endpoint, pushes };
}

/** Invites someone to the client account and returns their signed-in page. */
async function clientPerson(page: Page, browser: Browser, subAccountId: string, name: string) {
  const email = `${unique(name.split(" ")[0]!.toLowerCase())}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  await signUp(p, name, email);
  await p.goto(new URL((await linkIn())!).pathname);
  await p.getByRole("button", { name: "Accept invitation" }).click();
  await p.waitForURL(new RegExp(`/s/${subAccountId}`));
  const [user] = await db<{ id: string }[]>`select id from auth.users where email = ${email}`;
  return { page: p, id: user!.id };
}

test("chat and DM pushes go out at once, with high urgency, even while the chat is open on another device", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { agencyId, subAccountId } = await newWorkspace(page, "PushNow");
  const [owner] = await db<{ user_id: string }[]>`select user_id from memberships where agency_id = ${agencyId} and sub_account_id is null limit 1`;
  const cara = await clientPerson(page, browser, subAccountId, "Cara Client");
  const [general] = await db<{ id: string }[]>`select t.id from comm_topics t join comm_conversations c on c.id = t.conversation_id
    where c.kind = 'client' and c.sub_account_id = ${subAccountId} and t.is_default`;

  // The owner has the client's chat open on the desktop (this page) and a phone that should still buzz.
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  await expect(page.getByTestId("comm-messages")).toBeVisible();
  await expect.poll(async () => (await db`select 1 from comm_presence where user_id = ${owner!.user_id} and active_topic_id = ${general!.id}`).length).toBe(1);
  const ownerPhone = await phoneFor(owner!.user_id);

  // ── Cara writes in the shared chat: the owner's phone gets it within seconds ──
  await cara.page.goto(`/s/${subAccountId}/team-chat`);
  const box = cara.page.getByRole("textbox", { name: "Message #General" });
  await box.fill("Is the new landing page live?");
  await box.press("Enter");
  await expect(cara.page.getByTestId("comm-messages").getByText("Is the new landing page live?")).toBeVisible();
  await expect.poll(async () => (await ownerPhone.pushes()).length, { timeout: 10_000 }).toBe(1);
  const [chatPush] = await ownerPhone.pushes();
  expect(chatPush).toMatchObject({ urgency: "high", topic: general!.id, body: expect.stringContaining("Is the new landing page live?") });
  expect(chatPush!.link).toContain(`/agency/${agencyId}/chat?c=${subAccountId}`);
  // The desktop that's showing it got the message on screen too.
  await expect(page.getByTestId("comm-messages").getByText("Is the new landing page live?")).toBeVisible({ timeout: 40_000 });

  // ── A DM: Cara has it open on her laptop; her phone still gets the owner's message at once ──
  await page.getByTestId("comm-messages").locator(`button[data-person="${cara.id}"]`).first().click();
  await page.getByRole("menuitem", { name: "Message Cara" }).click();
  await page.waitForURL(new RegExp(`c=${subAccountId}&dm=${cara.id}`));
  const dmBox = page.getByRole("textbox", { name: "Message #General" });
  await dmBox.fill("Opening the DM, Cara.");
  await dmBox.press("Enter");
  await expect(page.getByTestId("comm-messages").getByText("Opening the DM, Cara.")).toBeVisible();
  await cara.page.goto(`/s/${subAccountId}/team-chat?view=messages`);
  await cara.page.locator("[data-client-dms] a").first().click();
  await expect(cara.page.getByText("Only the two of you see this")).toBeVisible();
  const [dmTopic] = await db<{ id: string }[]>`select t.id from comm_topics t join comm_conversations c on c.id = t.conversation_id
    where c.kind = 'client_dm' and c.sub_account_id = ${subAccountId}`;
  await expect.poll(async () => (await db`select 1 from comm_presence where user_id = ${cara.id} and active_topic_id = ${dmTopic!.id}`).length).toBe(1);
  const caraPhone = await phoneFor(cara.id);
  await dmBox.fill("Your invoice is attached privately.");
  await dmBox.press("Enter");
  await expect.poll(async () => (await caraPhone.pushes()).length, { timeout: 10_000 }).toBe(1);
  const [dmPush] = await caraPhone.pushes();
  expect(dmPush).toMatchObject({ urgency: "high", topic: dmTopic!.id, body: "Your invoice is attached privately." });
  expect(dmPush!.link).toBe(`/s/${subAccountId}/team-chat?dm=${owner!.user_id}`);
  await cara.page.context().close();
});

type Shown = { tag: string; icon: string | null; badge: string | null };

/**
 * Hands a push to this browser's service worker (public/sw.js), as its "push" handler gets it, and returns the
 * notifications it showed (showNotification is recorded instead: headless Chromium has no notifications).
 */
async function shownHere(context: BrowserContext, page: Page, payload: Record<string, unknown>): Promise<Shown[]> {
  const origin = new URL(page.url()).origin;
  const worker = context.serviceWorkers().find((w) => w.url() === `${origin}/sw.js`) ?? (await context.waitForEvent("serviceworker"));
  return worker.evaluate(async (data) => {
    const shown: Shown[] = [];
    const reg = (self as unknown as { registration: ServiceWorkerRegistration }).registration;
    reg.showNotification = async (_title: string, options?: NotificationOptions) => void shown.push({ tag: options?.tag ?? "", icon: options?.icon ?? null, badge: options?.badge ?? null });
    reg.getNotifications = async () => [];
    // App badges aren't there in headless Chromium either.
    for (const name of ["setAppBadge", "clearAppBadge"]) Object.defineProperty(self.navigator, name, { value: async () => undefined, configurable: true });
    try {
      // The handler's work starts before it calls waitUntil (which only a push service's own event may call).
      const PushEventOf = (self as unknown as { PushEvent: new (type: string, init: { data: string }) => Event }).PushEvent;
      self.dispatchEvent(new PushEventOf("push", { data }));
    } catch {
      // waitUntil on a dispatched event
    }
    // Asking the open windows takes at most 300 ms.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return shown;
  }, JSON.stringify(payload));
}
const pushHere = async (context: BrowserContext, page: Page, payload: Record<string, unknown>) => (await shownHere(context, page, payload)).map((n) => n.tag);

test("a device skips a chat push only while it's showing that topic in a visible, focused window", async ({ page, context }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "PushHere");
  const [general] = await db<{ id: string }[]>`select t.id from comm_topics t join comm_conversations c on c.id = t.conversation_id
    where c.kind = 'client' and c.sub_account_id = ${subAccountId} and t.is_default`;
  const [other] = await db<{ id: string }[]>`select t.id from comm_topics t join comm_conversations c on c.id = t.conversation_id
    where c.kind = 'internal_team' and c.agency_id = ${agencyId} and t.is_default`;
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  await expect(page.getByTestId("comm-messages")).toBeVisible();
  expect(await page.evaluate(async () => !!(await navigator.serviceWorker.ready).active)).toBe(true);
  expect(await page.evaluate(() => [document.visibilityState, document.hasFocus()])).toEqual(["visible", true]);
  const message = (topic: string, tag: string) => ({ title: "Acme · #General", body: "Cara: hello", link: `/agency/${agencyId}/chat?c=${subAccountId}&topic=${topic}`, tag, topic });

  // This window shows # General: its push is skipped here (the person's other devices still show it).
  expect(await pushHere(context, page, message(general!.id, "comm-here"))).toEqual([]);
  // Another topic: shown. So is a push with no topic (team alerts, conversations).
  expect(await pushHere(context, page, message(other!.id, "comm-elsewhere"))).toEqual(["comm-elsewhere"]);
  expect(await pushHere(context, page, { title: "Alert", body: "Hi", link: "/", tag: "alert-1" })).toEqual(["alert-1"]);

  // Away from the chat (another screen of the app): the same topic's push is shown.
  await page.goto(`/agency/${agencyId}/contacts`);
  await expect(page.getByTestId("comm-messages")).toHaveCount(0);
  expect(await pushHere(context, page, message(general!.id, "comm-left"))).toEqual(["comm-left"]);
});

test("notifications show ASR Media Pro's icon and badge, or the agency's own icon when the push brings one", async ({ page, context }) => {
  const { agencyId } = await newWorkspace(page, "PushIcon");
  await page.goto(`/agency/${agencyId}/contacts`);
  expect(await page.evaluate(async () => !!(await navigator.serviceWorker.ready).active)).toBe(true);
  // The new worker took over and dropped the placeholder's cache (asr-v1).
  await expect.poll(() => page.evaluate(() => caches.keys())).toEqual(expect.arrayContaining(["asr-v2-static"]));
  expect((await page.evaluate(() => caches.keys())).some((k) => k.startsWith("asr-v1"))).toBe(false);
  for (const path of ["/icon-192.png", "/brand/push-badge.png"]) {
    const res = await page.request.get(path);
    expect(res.status(), path).toBe(200);
    expect(res.headers()["content-type"], path).toBe("image/png");
  }

  const alert = { title: "Alert", body: "Hi", link: "/", tag: "icon-default" };
  expect(await shownHere(context, page, alert)).toEqual([{ tag: "icon-default", icon: "/icon-192.png", badge: "/brand/push-badge.png" }]);
  // A white-label agency's push: its own app icon, and the browser's own badge instead of ASR's.
  const own = "/api/app-icon?p=branding%2Fa%2Flogo-1.png&k=192&c=0f766e&v=1";
  expect(await shownHere(context, page, { ...alert, tag: "icon-own", icon: own })).toEqual([{ tag: "icon-own", icon: own, badge: null }]);
  // Only a path in this app: anything else falls back to ASR Media Pro's.
  for (const icon of ["https://evil.test/x.png", "//evil.test/x.png", "/\\evil.test/x.png", "javascript:alert(1)", 42]) {
    expect(await shownHere(context, page, { ...alert, tag: "icon-bad", icon }), String(icon)).toEqual([{ tag: "icon-bad", icon: "/icon-192.png", badge: "/brand/push-badge.png" }]);
  }
});
