import { afterEach, describe, expect, it, vi } from "vitest";
import { inPhoneApp, nativeBridge } from "../src/lib/native-bridge";
import { pushGate } from "../src/lib/push-browser";

// What the notifications gate does on a page (docs/COMM-HUB.md "Notifications are required"): browsers are asked, the
// phone app never is, because its WebView has no Web Push and it has its own notifications.
const WEBVIEW = "Mozilla/5.0 (Linux; Android 16; Pixel 10; wv) AppleWebKit/537.36 Version/4.0 Chrome/140.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

function open(userAgent: string, o: { capacitor?: unknown; permission?: NotificationPermission; standalone?: boolean } = {}) {
  const push = o.permission ? { PushManager: class {}, Notification: { permission: o.permission } } : {};
  vi.stubGlobal("window", { matchMedia: () => ({ matches: o.standalone ?? false }), ...push, ...(o.capacitor ? { Capacitor: o.capacitor } : {}) });
  vi.stubGlobal("navigator", { userAgent, maxTouchPoints: 5, ...(o.permission ? { serviceWorker: {} } : {}) });
  if (o.permission) vi.stubGlobal("Notification", { permission: o.permission });
}
afterEach(() => vi.unstubAllGlobals());

describe("in the phone app", () => {
  const capacitor = { isNativePlatform: () => true, Plugins: {} };

  it("lets the person in, on Android and iPhone", () => {
    open(`${WEBVIEW} ASRCRMApp/android`, { capacitor });
    expect(pushGate()).toBe("ok");
    open(`${IPHONE} ASRCRMApp/ios`, { capacitor });
    expect(pushGate()).toBe("ok");
  });

  it("already before Capacitor is there, from the user agent alone", () => {
    open(`${WEBVIEW} ASRCRMApp/android`);
    expect(nativeBridge()).toBeNull();
    expect(pushGate()).toBe("ok");
  });

  it("and from Capacitor alone, without the app's user agent or plugins", () => {
    open(WEBVIEW, { capacitor: { isNativePlatform: () => true } });
    expect(pushGate()).toBe("ok");
  });

  it("whatever Web Push the WebView claims to have", () => {
    for (const permission of ["denied", "default", "granted"] as const) {
      open(`${WEBVIEW} ASRCRMApp/android`, { capacitor, permission });
      expect(pushGate()).toBe("ok");
    }
  });
});

describe("in a browser", () => {
  it("stops one without Web Push, other apps' WebViews and Capacitor on the web included", () => {
    open(WEBVIEW);
    expect(pushGate()).toBe("unsupported");
    open(WEBVIEW, { capacitor: { isNativePlatform: () => false, Plugins: {} } });
    expect(inPhoneApp()).toBe(false);
    expect(pushGate()).toBe("unsupported");
  });

  it("shows an iPhone the Home Screen steps until the app is added", () => {
    open(IPHONE);
    expect(pushGate()).toBe("ios-install");
    open(IPHONE, { standalone: true });
    expect(pushGate()).toBe("unsupported");
  });

  it("goes by the browser's permission", () => {
    for (const [permission, gate] of [["default", "ask"], ["denied", "denied"], ["granted", "granted"]] as const) {
      open("Mozilla/5.0 (Windows NT 10.0) Chrome/140.0 Safari/537.36", { permission });
      expect(pushGate()).toBe(gate);
    }
  });
});
