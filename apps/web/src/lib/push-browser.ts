/**
 * Web Push in this browser (docs/COMM-HUB.md "Push"): the shared steps behind Your account → Notifications and the
 * notifications gate. Browser-only; nothing here talks to the server.
 */
import { inPhoneApp } from "./native-bridge";

export function isStandalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function isIos(): boolean {
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/** A short name for this device, from the browser's user agent ("Chrome on Android"). */
export function deviceLabel(ua: string): string {
  const os = /Android/.test(ua) ? "Android" : /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Windows/.test(ua) ? "Windows" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return os ? `${browser} on ${os}` : browser;
}

export function base64UrlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function pushRegistration(): Promise<ServiceWorkerRegistration> {
  return (await navigator.serviceWorker.getRegistration("/")) ?? (await navigator.serviceWorker.register("/sw.js", { scope: "/" }));
}

export function pushSupported(): boolean {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/**
 * What the notifications gate does on this page before anything is asked: "ok" lets the person in, "granted" means only
 * this device's subscription is left. The phone app always gets in: a WebView has no Web Push, and the app has its own
 * (FCM / APNs, native-app-bridge.tsx).
 */
export function pushGate(): "ok" | "granted" | "ask" | "denied" | "ios-install" | "unsupported" {
  if (inPhoneApp()) return "ok";
  if (!pushSupported()) return isIos() && !isStandalone() ? "ios-install" : "unsupported";
  return Notification.permission === "default" ? "ask" : Notification.permission;
}

/** This browser's current push subscription, if any (no prompt). */
export async function currentPushSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration("/");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

export type PushDeviceInput = { endpoint: string; p256dh: string; auth: string; label: string };

/**
 * Subscribes this browser for the server's key (permission must already be granted), replacing a subscription made
 * with another key, which can't receive our pushes. Returns what the server saves.
 */
export async function subscribeThisDevice(publicKey: string): Promise<PushDeviceInput> {
  const reg = await pushRegistration();
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const key = base64UrlToBytes(publicKey);
  const current = sub?.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
  if (sub && current && (current.length !== key.length || current.some((b, i) => b !== key[i]))) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  return deviceInput(sub);
}

export function deviceInput(sub: PushSubscription): PushDeviceInput {
  const json = sub.toJSON();
  return { endpoint: sub.endpoint, p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "", label: deviceLabel(navigator.userAgent) };
}

export type BrowserKind = "ios" | "android" | "safari-mac" | "firefox" | "chromium" | "other";

/** Which unblock steps to show. */
export function browserKind(ua: string, touch = 0): BrowserKind {
  if (/iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1)) return "ios";
  if (/Android/.test(ua)) return "android";
  if (/Firefox\//.test(ua)) return "firefox";
  if (/Chrome\/|Chromium\/|Edg\//.test(ua)) return "chromium";
  if (/Safari\//.test(ua) && /Macintosh/.test(ua)) return "safari-mac";
  return "other";
}
