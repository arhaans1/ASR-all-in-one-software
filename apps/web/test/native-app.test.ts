import { beforeEach, describe, expect, it, vi } from "vitest";

// The ASR CRM phone app (docs/MOBILE-APP.md): telling it apart, the iPhone's plan guard, saving and forgetting its
// push token, and what a notification does while the app is open.
vi.mock("server-only", () => ({}));
let userAgent = "";
const jar = new Map<string, string>();
const set: unknown[][] = [];
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": userAgent }),
  cookies: async () => ({
    get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined),
    set: (n: string, v: string, o: unknown) => (set.push([n, v, o]), jar.set(n, v)),
  }),
}));
let impersonating = false;
let signedOut = false;
vi.mock("../src/lib/session", () => ({
  asRealUser: async (fn: (tx: unknown) => Promise<unknown>) => {
    if (signedOut) throw new Error("NEXT_REDIRECT");
    return fn({});
  },
  getImpersonation: async () => (impersonating ? { id: "x" } : null),
}));
const registered: Record<string, unknown>[] = [];
const removed: string[] = [];
vi.mock("@asr/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asr/core")>()),
  registerNativeDevice: async (_tx: unknown, input: Record<string, unknown>) => void registered.push(input),
  unregisterNativeDevice: async (_tx: unknown, id: string) => void removed.push(id),
}));

const { nativePlatformOf, appPath } = await import("../src/lib/native-app-ua");
const { assertPlanPurchasesAllowed, forgetNativeDevice, hidePlanPurchases, nativeApp } = await import("../src/lib/native-app");
const { POST, DELETE } = await import("../src/app/api/push/native/route");
const { foregroundNotice, OPEN_EVENT, openInPage, pushPath, SHOWING_EVENT, tappedPath } = await import("../src/lib/native-bridge");

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 ASRCRMApp/ios";
const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 10; wv) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36 ASRCRMApp/android";
const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Version/19.0 Mobile/15E148 Safari/604.1";
const TOKEN = "ab".repeat(32);

beforeEach(() => {
  userAgent = IPHONE;
  jar.clear();
  set.length = registered.length = removed.length = 0;
  impersonating = signedOut = false;
});

describe("telling the app apart", () => {
  it("by the user agent it adds, on either phone, and nothing else", async () => {
    expect([nativePlatformOf(IPHONE), nativePlatformOf(ANDROID), nativePlatformOf(SAFARI), nativePlatformOf(null), nativePlatformOf("xASRCRMApp/iosy")]).toEqual(["ios", "android", null, null, null]);
    expect(await nativeApp()).toBe("ios");
  });

  it("plan purchases are hidden and refused only in the iPhone app", async () => {
    expect(await hidePlanPurchases()).toBe(true);
    await expect(assertPlanPurchasesAllowed()).rejects.toThrow("can't be changed in this app");
    for (const ua of [ANDROID, SAFARI, ""]) {
      userAgent = ua;
      expect(await hidePlanPurchases()).toBe(false);
      await assertPlanPurchasesAllowed();
    }
  });
});

describe("/api/push/native", () => {
  const post = (body: unknown, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) =>
    POST(new Request("https://crm.example.test/api/push/native", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));

  it("saves the phone's token for the signed-in person, naming the phone with a cookie the page can't read", async () => {
    expect((await post({ platform: "ios", token: TOKEN, appVersion: "1.0 (1)" })).status).toBe(200);
    const [name, id, options] = set[0]! as [string, string, Record<string, unknown>];
    expect(name).toBe("asr_app_device");
    expect(options).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });
    expect(registered).toEqual([{ platform: "ios", token: TOKEN, deviceId: id, appVersion: "1.0 (1)", voipToken: undefined, callVersion: undefined }]);
    // Version 1.1 also rings for calls by itself, on an iPhone with a second token.
    await post({ platform: "ios", token: TOKEN, voipToken: "ef".repeat(32), calls: 1 });
    expect(registered.pop()).toMatchObject({ voipToken: "ef".repeat(32), callVersion: 1 });
    expect((await post({ platform: "ios", token: TOKEN, voipToken: "nope", calls: 1 })).status).toBe(400);
    // The same phone keeps its name.
    await post({ platform: "ios", token: "cd".repeat(32) });
    expect(registered[1]).toMatchObject({ deviceId: id });
  });

  it("refuses other sites, bad tokens, another platform's app, browsers and \"log in as\"", async () => {
    expect((await post({ platform: "ios", token: TOKEN }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post({ platform: "ios", token: TOKEN }, { origin: "https://evil.test", host: "crm.example.test" })).status).toBe(403);
    for (const body of [{ platform: "ios", token: "zz" }, { platform: "android", token: `f${"a".repeat(40)}` }, { platform: "web", token: TOKEN }, null]) expect((await post(body)).status).toBe(400);
    userAgent = SAFARI;
    expect((await post({ platform: "ios", token: TOKEN })).status).toBe(400);
    userAgent = IPHONE;
    impersonating = true;
    expect((await post({ platform: "ios", token: TOKEN })).status).toBe(403);
    expect(registered).toEqual([]);
  });

  it("forgets the phone when asked, and at sign-out even if the session already ended", async () => {
    jar.set("asr_app_device", "phone-1");
    expect((await DELETE(new Request("https://crm.example.test/api/push/native", { method: "DELETE", headers: { "sec-fetch-site": "same-origin" } }))).status).toBe(200);
    await forgetNativeDevice();
    expect(removed).toEqual(["phone-1", "phone-1"]);
    signedOut = true;
    await forgetNativeDevice();
    jar.clear();
    signedOut = false;
    await forgetNativeDevice(); // a browser: nothing to forget
    expect(removed).toHaveLength(2);
  });
});

describe("notifications in the open app", () => {
  const target = new EventTarget();
  vi.stubGlobal("window", target);

  it("only ever opens the app's own pages", () => {
    expect(appPath("/s/1/team-chat?topic=2")).toBe("/s/1/team-chat?topic=2");
    for (const bad of ["//evil.test", "/\\evil.test", "https://evil.test", "javascript:alert(1)", "", 5, undefined]) expect(appPath(bad)).toBeNull();
    expect(pushPath({ data: { url: "//evil.test" } })).toBeNull();
  });

  it("shows a notice, except for calls (the call dock rings) and the chat already on screen", () => {
    const push = { title: "Asha", body: "Hi", data: { url: "/x", kind: "message", topic: "t1" } };
    expect(foregroundNotice(push)).toEqual({ title: "Asha", body: "Hi", url: "/x" });
    expect(foregroundNotice({ ...push, data: { ...push.data, kind: "call" } })).toBeNull();
    const showing = (e: Event) => (e as CustomEvent<{ topic: string }>).detail.topic === "t1" && e.preventDefault();
    target.addEventListener(SHOWING_EVENT, showing);
    expect(foregroundNotice(push)).toBeNull();
    expect(foregroundNotice({ ...push, data: { ...push.data, topic: "t2" } })).not.toBeNull();
    target.removeEventListener(SHOWING_EVENT, showing);
  });

  it("lets the page open a tapped link itself when it can", () => {
    expect(openInPage("/x?call=1")).toBe(false);
    const take = (e: Event) => e.preventDefault();
    target.addEventListener(OPEN_EVENT, take);
    expect(openInPage("/x?call=1")).toBe(true);
    target.removeEventListener(OPEN_EVENT, take);
  });

  it("opens a tapped notification's own chat, once, from what either phone's plugin reports", () => {
    const url = "/agency/a1/chat?c=s1&topic=t1&thread=m1";
    // Android: the FCM data values are the intent's extras, beside Google's own. iPhone: the payload with its `aps`.
    const android = { actionId: "tap", notification: { id: "0:1%a", data: { url, kind: "message", topic: "t1", "google.sent_time": 1, from: "123" } } };
    const iphone = { actionId: "tap", notification: { id: "9B2E", title: "Asha", body: "Hi", data: { aps: { badge: 1 }, url, kind: "message" } } };
    expect(tappedPath(android, 1_000)).toBe(url);
    expect(tappedPath(iphone, 1_000)).toBe(url);
    expect(tappedPath(iphone, 1_200)).toBeNull(); // the same tap, told twice
    expect(tappedPath(android, 1_300)).toBe(url);
    expect(tappedPath(android, 60_000)).toBe(url);
    // Without an id nothing can be told apart: every tap opens.
    const plain = { actionId: "tap", notification: { data: { url: "/agency/a1/chat?team=dm:u1&topic=t2" } } };
    expect([tappedPath(plain), tappedPath(plain)]).toEqual(Array(2).fill(plain.notification.data.url));
    for (const nothing of [{ ...plain, actionId: "dismiss" }, { actionId: "tap" }, { actionId: "tap", notification: { data: { url: "//evil.test" } } }, null]) expect(tappedPath(nothing)).toBeNull();
  });
});

describe("the service worker", () => {
  it("is registered in browsers, and taken out in the phone app", async () => {
    const register = vi.fn(async () => undefined);
    const unregister = vi.fn(async () => true);
    const run = (ua: string, registerServiceWorker: (script: string, scope: string) => void) => {
      vi.stubGlobal("navigator", { userAgent: ua, serviceWorker: { register, getRegistrations: async () => [{ unregister }] } });
      registerServiceWorker("/sw.js", "/");
      return Promise.resolve();
    };
    vi.stubGlobal("window", Object.assign(new EventTarget(), { isSecureContext: true, matchMedia: () => ({ matches: false }) }));
    vi.stubGlobal("document", { readyState: "complete" });
    vi.stubGlobal("navigator", { userAgent: ANDROID, maxTouchPoints: 5 });
    const { registerServiceWorker } = await import("../src/components/install-prompt");
    await run(ANDROID, registerServiceWorker);
    await vi.waitFor(() => expect(unregister).toHaveBeenCalledOnce());
    expect(register).not.toHaveBeenCalled();
    await run(SAFARI, registerServiceWorker);
    expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
    expect(unregister).toHaveBeenCalledOnce();
  });
});
