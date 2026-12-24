"use client";

import { BellOff, BellRing, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { forgetNativeToken, nativeBridge, nativePushOff, type NativePermission } from "@/lib/native-bridge";
import { nativeCallInfo, nativeCalls } from "@/lib/native-calls";

/** Notifications on this phone, inside the ASR CRM app (docs/MOBILE-APP.md): the system asks, NativeAppBridge saves the token. */
export function NativePushSettings({ ready }: { ready: boolean }) {
  const router = useRouter();
  const [status, setStatus] = useState<"loading" | "unavailable" | "denied" | "off" | "on">("loading");
  const [busy, setBusy] = useState(false);
  /** Android 14 and later: calls may not fill the lock screen until the person allows it. */
  const [noFullScreen, setNoFullScreen] = useState(false);
  const show = (p: NativePermission) => setStatus(p === "denied" ? "denied" : p === "granted" && !nativePushOff.get() ? "on" : "off");

  useEffect(() => {
    const push = nativeBridge()?.plugins.PushNotifications;
    const look = () => {
      if (!push) return setStatus("unavailable");
      if (document.visibilityState === "visible") void push.checkPermissions().then((r) => show(r.receive), () => setStatus("unavailable"));
      void nativeCallInfo().then((c) => setNoFullScreen(c?.fullScreen === false));
    };
    look();
    // Back from the phone's Settings: look again.
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);

  async function turnOn() {
    const push = nativeBridge()?.plugins.PushNotifications;
    if (!push) return;
    setBusy(true);
    try {
      const { receive } = await push.requestPermissions();
      if (receive === "granted") {
        nativePushOff.set(false);
        await push.register();
        setTimeout(() => router.refresh(), 1500);
      }
      show(receive);
    } catch {
      toast.error("Couldn't turn notifications on for this phone.");
    } finally {
      setBusy(false);
    }
  }
  async function turnOff() {
    setBusy(true);
    try {
      if (!(await forgetNativeToken())) throw new Error("refused");
      nativePushOff.set(true);
      setStatus("off");
      router.refresh();
    } catch {
      toast.error("Couldn't turn notifications off. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!ready) return <p className="text-sm text-muted">Notifications aren&apos;t set up on this server yet.</p>;
  const spinner = busy ? <Loader2 className="animate-spin" /> : null;
  if (status === "loading") return <p className="text-sm text-muted">Checking this phone…</p>;
  if (status === "unavailable") return <p className="text-sm text-muted">This phone doesn&apos;t support notifications.</p>;
  if (status === "denied") return <p className="text-sm text-muted">Notifications are off for ASR CRM. Turn them on in your phone&apos;s Settings, under Notifications, then come back here.</p>;
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      {status === "on" ? (
        <>
          <span className="flex items-center gap-2 text-ink"><BellRing className="size-4 text-success" /> On for this phone.</span>
          <Button variant="secondary" size="sm" onClick={turnOff} disabled={busy}>{spinner ?? <BellOff />} Turn off</Button>
          {noFullScreen ? (
            <p className="flex w-full flex-wrap items-center gap-3 text-muted">
              Calls can&apos;t fill the lock screen on this phone yet.
              <Button variant="secondary" size="sm" onClick={() => void nativeCalls()?.openFullScreenSettings?.()}>Allow full-screen calls</Button>
            </p>
          ) : null}
        </>
      ) : (
        <>
          <span className="text-muted">Off for this phone.</span>
          <Button size="sm" onClick={turnOn} disabled={busy}>{spinner ?? <BellRing />} Turn on notifications</Button>
        </>
      )}
    </div>
  );
}
