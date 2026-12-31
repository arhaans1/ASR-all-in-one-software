/**
 * The phone app's native side as a web page sees it (docs/MOBILE-APP.md "The web bridge"). The app injects
 * `window.Capacitor` with its plugins into the app's own pages, so the web app needs no Capacitor package; in a browser
 * none of this exists and everything here answers null. Browser-only.
 */
import { appPath, nativePlatformOf, type NativePlatform } from "./native-app-ua";

type Handle = { remove: () => unknown };
type Listen = (event: string, cb: (data: never) => void) => Handle | Promise<Handle>;
export type NativePermission = "granted" | "denied" | "prompt" | "prompt-with-rationale";
export type NativePush = { id?: string; title?: string; body?: string; data?: Record<string, unknown> };
export type NativePushTap = { actionId?: string; notification?: NativePush };

export type NativeCallInfo = {
  /** NATIVE_CALLS_VERSION in packages/core/src/push-native.ts. */
  version: number;
  voipToken?: string | null;
  /** The call ringing or on in the phone's own call screen. */
  callId?: string | null;
  /** Android 14 and later: whether a call may fill the lock screen. */
  fullScreen?: boolean;
};
/** The app's own calls plugin (native-calls.ts); missing in version 1.0 of the app. */
export type NativeCallsPlugin = {
  addListener: Listen;
  info: () => Promise<NativeCallInfo>;
  update: (o: { callId: string; state: "active" | "connected" | "ended" }) => Promise<void>;
  idle: () => Promise<void>;
  setMuted: (o: { callId: string; muted: boolean }) => Promise<void>;
  setSpeaker: (o: { on: boolean }) => Promise<void>;
  openFullScreenSettings?: () => Promise<void>;
};

type Plugins = {
  AsrCalls?: NativeCallsPlugin;
  PushNotifications?: {
    addListener: Listen;
    checkPermissions: () => Promise<{ receive: NativePermission }>;
    requestPermissions: () => Promise<{ receive: NativePermission }>;
    register: () => Promise<void>;
  };
  App?: { addListener: Listen; getInfo: () => Promise<{ version?: string; build?: string }>; minimizeApp?: () => Promise<void> };
};

export type NativeBridge = { platform: NativePlatform; plugins: Plugins };

export function nativeBridge(): NativeBridge | null {
  if (typeof window === "undefined") return null;
  const cap = (window as Window & { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: Plugins } }).Capacitor;
  const platform = nativePlatformOf(navigator.userAgent);
  return platform && cap?.isNativePlatform?.() && cap.Plugins ? { platform, plugins: cap.Plugins } : null;
}

/**
 * Whether this page is open in the phone app, even when its plugins can't be used. The user agent is there from the page's
 * first script on, so this never answers "no" first and "yes" later while Capacitor starts; Capacitor's own answer
 * covers an app without our user agent.
 */
export function inPhoneApp(): boolean {
  if (typeof window === "undefined") return false;
  const cap = (window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return nativePlatformOf(navigator.userAgent) !== null || cap?.isNativePlatform?.() === true;
}

const OFF_KEY = "asr-app-push-off";
/** The person turned notifications off on this phone (Your account → Notifications); opening the app leaves them off. */
export const nativePushOff = {
  get: () => {
    try {
      return localStorage.getItem(OFF_KEY) === "1";
    } catch {
      return false;
    }
  },
  set: (off: boolean) => {
    try {
      if (off) localStorage.setItem(OFF_KEY, "1");
      else localStorage.removeItem(OFF_KEY);
    } catch {}
  },
};

let saving: Promise<unknown> | null = null;
let leaving = false;

/**
 * Sends this phone's push token to the server; the session cookie says whose it is. `calls`: the app rings for calls by
 * itself (without it the phone gets ordinary call notifications). Not once signing out has begun.
 */
export async function saveNativeToken(platform: NativePlatform, token: string, appVersion: string | null, calls: NativeCallInfo | null = null, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  if (leaving) return false;
  const request = fetchImpl("/api/push/native", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ platform, token, appVersion, ...(calls ? { calls: calls.version, ...(platform === "ios" ? { voipToken: calls.voipToken ?? null } : {}) } : {}) }) });
  saving = request;
  try {
    const res = await request;
    return res.ok && !res.redirected;
  } finally {
    if (saving === request) saving = null;
  }
}

/** Waits for a token being saved right now (3 seconds at most), so taking the phone off the list always comes last. */
const saved = () => Promise.race([Promise.resolve(saving).catch(() => undefined), new Promise((done) => setTimeout(done, 3000))]);

export async function forgetNativeToken(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  await saved();
  const res = await fetchImpl("/api/push/native", { method: "DELETE" });
  return res.ok && !res.redirected;
}

/**
 * Signing out takes the phone off the list on the server. A token still being saved could land after that and leave a
 * signed-out phone getting the person's messages, so the sign-out form waits for it.
 */
export function holdSignOut(e: SubmitEvent) {
  const form = e.target;
  if (!(form instanceof HTMLFormElement) || form.getAttribute("action") !== "/auth/signout") return;
  leaving = true;
  if (!saving) return;
  e.preventDefault();
  void saved().then(() => form.submit());
}

// ── Between the bridge and open screens ──────────────────────────────────────────────────────────────────────────

/** Asks the page to open a tapped notification's link itself (the call dock: calls are answered in place). */
export const OPEN_EVENT = "asr-app-open";
/** Asks whether a chat topic is on screen, so its message needs no notice. */
export const SHOWING_EVENT = "asr-app-showing-topic";
/** Android's Back button: something open over the page closes itself and takes it. */
export const BACK_EVENT = "asr-app-back";

/** The app path in a notification's data, or null when it has none that's safe to open. */
export const pushPath = (push: NativePush | null | undefined) => appPath(push?.data?.url);

let lastTap: { id: string; at: number } | null = null;
/**
 * Where a tapped notification goes, or null for nothing to open: dismissed, no path of ours, or the same tap told twice
 * (an iPhone can report the tap that started the app both to the scene and to the notification centre).
 */
export function tappedPath(tap: NativePushTap | null | undefined, now = Date.now()): string | null {
  if (tap?.actionId !== "tap") return null;
  const path = pushPath(tap.notification);
  const id = tap.notification?.id;
  if (!path || !id) return path;
  const again = lastTap?.id === id && now - lastTap.at < 10_000;
  lastTap = { id, at: now };
  return again ? null : path;
}

/** Hands a link to the page; true when something on it opened it. */
export function openInPage(url: string): boolean {
  return !window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: { url }, cancelable: true }));
}

/** Android's Back button was pressed; true when something open over the page closed instead. */
export function backInPage(): boolean {
  return !window.dispatchEvent(new CustomEvent(BACK_EVENT, { cancelable: true }));
}

/** Whether a chat on this page is showing the topic. */
export function topicOnScreen(topic: unknown): boolean {
  return typeof topic === "string" && !window.dispatchEvent(new CustomEvent(SHOWING_EVENT, { detail: { topic }, cancelable: true }));
}

/** What to do with a push that arrives while the app is open: calls ring in the call dock, open chats need nothing. */
export function foregroundNotice(push: NativePush): { title: string; body: string; url: string | null } | null {
  const kind = push.data?.kind;
  if (kind === "call" || kind === "call-ended") return null;
  if (topicOnScreen(push.data?.topic)) return null;
  return push.title ? { title: push.title, body: push.body ?? "", url: pushPath(push) } : null;
}
