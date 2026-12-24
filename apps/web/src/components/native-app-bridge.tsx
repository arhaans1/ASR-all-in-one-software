"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { toast } from "sonner";
import { nativeCallInfo, onNativeCall } from "@/lib/native-calls";
import { foregroundNotice, holdSignOut, nativeBridge, nativePushOff, openInPage, pushPath, saveNativeToken, type NativePush } from "@/lib/native-bridge";
import { appPath } from "@/lib/native-app-ua";

/**
 * Joins the signed-in app to the phone app around it (docs/MOBILE-APP.md "The web bridge"): asks once for
 * notifications, saves this phone's push token for the person, opens the screen of a tapped notification, shows a
 * notice for one that arrives while the app is open, opens a call answered on the phone's call screen, and handles
 * Android's Back button. Rendered only in the app.
 */
export function NativeAppBridge() {
  const router = useRouter();
  useEffect(() => {
    const native = nativeBridge();
    if (!native) return;
    const { PushNotifications: push, App: app } = native.plugins;
    const handles: Promise<{ remove: () => unknown }>[] = [];
    const on = (plugin: { addListener: (event: string, cb: (data: never) => void) => unknown } | undefined, event: string, cb: (data: never) => void) => {
      if (plugin) handles.push(Promise.resolve(plugin.addListener(event, cb) as { remove: () => unknown }));
    };

    const open = (url: string | null) => {
      if (!url || openInPage(url)) return;
      // A call's link is read when its page loads, so it's a fresh load, not a client-side move.
      if (new URL(url, window.location.origin).searchParams.has("call")) window.location.assign(url);
      else router.push(url);
    };

    let token: string | null = null;
    let seen: ReturnType<typeof setTimeout> | undefined;
    const save = async () => {
      if (!token || nativePushOff.get()) return;
      const info = await app?.getInfo().catch(() => null);
      await saveNativeToken(native.platform, token, info?.version ? `${info.version} (${info.build ?? "?"})` : null, await nativeCallInfo());
    };
    // An iPhone's PushKit token can come after the ordinary one, or change later.
    const stopToken = onNativeCall("voipToken", () => void save().catch(() => undefined));
    // Answered on the phone's own call screen: the call dock takes it here, or its link opens.
    const stopAnswered = onNativeCall<{ url?: unknown }>("answered", ({ url }) => open(appPath(url)));
    on(push, "registration", ({ value }: { value: string }) => {
      token = value;
      void save().catch(() => undefined); // offline: the next time the app opens saves it
    });
    on(push, "registrationError", (e: unknown) => console.warn("push registration failed", e));
    on(push, "pushNotificationActionPerformed", ({ actionId, notification }: { actionId: string; notification: NativePush }) => {
      if (actionId === "tap") open(pushPath(notification));
    });
    on(push, "pushNotificationReceived", (n: NativePush) => {
      // Seen in the open app, so it shouldn't count on the icon: saving the token again puts the count back to 0.
      clearTimeout(seen);
      seen = setTimeout(() => void save().catch(() => undefined), 3000);
      const notice = foregroundNotice(n);
      if (!notice) return;
      toast(notice.title, { description: notice.body, ...(notice.url ? { action: { label: "Open", onClick: () => open(notice.url) } } : {}) });
    });

    // Every time the app opens or comes back: the token may have changed, and saving it clears the badge count.
    let last = 0;
    const register = async (ask: boolean) => {
      if (!push || nativePushOff.get() || Date.now() - last < 30_000) return;
      let { receive } = await push.checkPermissions();
      if (ask && receive.startsWith("prompt")) ({ receive } = await push.requestPermissions());
      if (receive !== "granted") return;
      last = Date.now();
      await push.register();
    };
    // The app starts itself unseen when a call comes in (iPhone): that isn't the person opening it.
    const opened = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", opened);
      void register(true).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", opened);
    opened();
    on(app, "resume", () => void register(false).catch(() => undefined));
    if (native.platform === "android") {
      on(app, "backButton", ({ canGoBack }: { canGoBack: boolean }) => {
        if (canGoBack) window.history.back();
        else void app?.minimizeApp?.();
      });
    }
    document.addEventListener("submit", holdSignOut, true);
    return () => {
      document.removeEventListener("submit", holdSignOut, true);
      document.removeEventListener("visibilitychange", opened);
      stopToken();
      stopAnswered();
      clearTimeout(seen);
      for (const h of handles) void h.then((x) => x.remove()).catch(() => undefined);
    };
  }, [router]);
  return null;
}
