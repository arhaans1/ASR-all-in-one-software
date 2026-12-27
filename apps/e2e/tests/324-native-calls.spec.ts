import { expect, test } from "@playwright/test";
import { db, newWorkspace, signUp, unique, uniquePhone } from "./helpers";

// Calls that ring by themselves in the phone app (docs/MOBILE-APP.md "Calls"): a browser with the app's user agent and a
// stand-in for its AsrCalls plugin. The phone's call screen answers, mutes and hangs up a real WebRTC call in the page,
// the page tells it how the call goes, and a native Decline reaches the server.
test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
    ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
  },
  permissions: ["microphone"],
});

const TOKEN = "cd".repeat(32);
const VOIP = "ef".repeat(32);
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile ASRCRMApp/ios";

test("phone app: a call answered, muted and hung up on the phone's own call screen, and one declined there", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Nativa");
  const [owner] = await db<{ user_id: string }[]>`select user_id from agency_members where agency_id = ${agencyId} and role = 'owner'`;
  await db`insert into projects (agency_id, sub_account_id, name, operator_id) values (${agencyId}, ${subAccountId}, 'Launch', ${owner!.user_id})`;
  await page.goto(`/agency/${agencyId}/team`);
  await page.locator(`[data-call-settings="${owner!.user_id}"]`).click();
  const settings = page.getByRole("dialog");
  await settings.getByLabel("Enable client voice calls").check();
  for (const d of ["Sat", "Sun"]) await settings.getByRole("button", { name: d, exact: true }).click();
  await settings.getByLabel("From").fill("00:00");
  await settings.getByLabel("To").fill("23:59");
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(settings).toHaveCount(0);

  // The client.
  const email = `${unique("cleo")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const client = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ["microphone"] });
  const cleo = await client.newPage();
  await signUp(cleo, "Cleo Client", email);
  await cleo.goto(new URL((await linkIn())!).pathname);
  await cleo.getByRole("button", { name: "Accept invitation" }).click();
  await cleo.waitForURL(new RegExp(`/s/${subAccountId}`));

  // The owner's iPhone, version 1.1. The plugin keeps what the page tells it.
  const state = await page.context().storageState();
  await page.close();
  const iphone = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: UA, storageState: state, permissions: ["microphone"] });
  await iphone.addInitScript(
    ({ token, voip }) => {
      const listeners: Record<string, ((e: unknown) => void)[]> = {};
      const told: string[] = [];
      const on = (name: string) => ({
        addListener: (event: string, fn: (e: unknown) => void) => {
          (listeners[`${name}.${event}`] ??= []).push(fn);
          return Promise.resolve({ remove: () => Promise.resolve() });
        },
      });
      const fire = (key: string, e: unknown) => (listeners[key] ?? []).forEach((fn) => fn(e));
      const say = (what: string) => (told.push(what), Promise.resolve());
      Object.assign(window, {
        __fire: fire,
        __told: told,
        Capacitor: {
          isNativePlatform: () => true,
          Plugins: {
            PushNotifications: {
              ...on("push"),
              checkPermissions: () => Promise.resolve({ receive: "granted" }),
              requestPermissions: () => Promise.resolve({ receive: "granted" }),
              register: () => (setTimeout(() => fire("push.registration", { value: token }), 50), Promise.resolve()),
            },
            App: { ...on("app"), getInfo: () => Promise.resolve({ version: "1.1", build: "2" }) },
            AsrCalls: {
              ...on("calls"),
              info: () => Promise.resolve({ version: 1, voipToken: voip }),
              update: (o: { state: string }) => say(o.state),
              idle: () => say("idle"),
              setMuted: (o: { muted: boolean }) => say(`muted ${o.muted}`),
              setSpeaker: (o: { on: boolean }) => say(`speaker ${o.on}`),
            },
          },
        },
      });
    },
    { token: TOKEN, voip: VOIP },
  );
  const phone = await iphone.newPage();
  const fire = (event: string, data: unknown) => phone.evaluate(([k, e]) => (window as unknown as { __fire: (k: string, e: unknown) => void }).__fire(`calls.${k as string}`, e), [event, data] as const);
  const told = () => phone.evaluate(() => (window as unknown as { __told: string[] }).__told);
  const device = async () => (await db<{ voip_token: string; call_version: number; app_version: string; call_done: string | null }[]>`select voip_token, call_version, app_version, call_done from device_push_tokens where token = ${TOKEN}`)[0];
  const latest = async () => (await db<{ id: string; status: string; end_reason: string | null }[]>`select id, status, end_reason from comm_calls where sub_account_id = ${subAccountId} order by created_at desc limit 1`)[0]!;

  await phone.goto(`/agency/${agencyId}`);
  await expect.poll(device).toEqual({ voip_token: VOIP, call_version: 1, app_version: "1.1 (2)", call_done: null });
  await expect.poll(told).toEqual(["idle"]);

  // ── It rings on the phone; Answer there answers it in the page ──
  await cleo.goto(`/s/${subAccountId}/team-chat`);
  await cleo.locator('[data-call-manager="online"]').click();
  await expect(phone.locator('[data-call-dock="incoming"]')).toBeVisible({ timeout: 20_000 });
  const first = await latest();
  await fire("ringing", { callId: first.id });
  await fire("answered", { callId: first.id, url: `/agency/${agencyId}/chat?c=${subAccountId}&call=${first.id}` });
  await expect(phone.locator('[data-call-dock="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect(cleo.locator('[data-call-dock="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect.poll(told).toEqual(["idle", "active", "connected"]);
  // This phone answered: it isn't told to stop ringing.
  expect((await device())!.call_done).toBe(first.id);

  // Muted on the phone's screen, then on the page's; the loudspeaker.
  await fire("muted", { callId: first.id, muted: true });
  await phone.getByRole("button", { name: "Unmute" }).click();
  await phone.getByRole("button", { name: "Speaker" }).click();
  await expect(phone.getByRole("button", { name: "Speaker" })).toHaveAttribute("aria-pressed", "true");
  expect((await told()).slice(3)).toEqual(["muted false", "speaker true"]);

  // Hung up there.
  await fire("ended", { callId: first.id });
  await expect(phone.locator("[data-call-dock]")).toHaveCount(0);
  await expect(cleo.locator("[data-call-dock]")).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(async () => (await latest()).status).toBe("ended");

  // ── Declined there: the app itself tells the server, with the web view's cookies ──
  await db`update comm_calls set created_at = created_at - interval '10 seconds' where sub_account_id = ${subAccountId}`;
  await cleo.locator('[data-call-manager="online"]').click();
  await expect(phone.locator('[data-call-dock="incoming"]')).toBeVisible({ timeout: 20_000 });
  const second = await latest();
  expect(second.id).not.toBe(first.id);
  const declined = await phone.request.post(`/api/comm-calls/${second.id}/decline`, { headers: { "user-agent": "ASRCRMApp/ios" } });
  expect(await declined.json()).toEqual({ status: "declined" });
  await expect(phone.locator("[data-call-dock]")).toHaveCount(0, { timeout: 20_000 });
  expect((await device())!.call_done).toBe(second.id);
  // Answering a call that's over: the phone's call screen is told.
  await fire("answered", { callId: second.id, url: `/agency/${agencyId}/chat?c=${subAccountId}&call=${second.id}` });
  await expect(phone.getByText("That call has ended.")).toBeVisible();
  expect((await told()).at(-1)).toBe("ended");
  await iphone.close();
  await client.close();
});
