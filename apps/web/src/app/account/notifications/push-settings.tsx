"use client";

import { useEffect, useState } from "react";
import { BellOff, BellRing, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { isIos, isStandalone, pushSupported, subscribeThisDevice } from "@/lib/push-browser";
import { removeThisDeviceAction, savePushDeviceAction } from "./actions";

export { deviceLabel } from "@/lib/push-browser";

type Status = "loading" | "unsupported" | "ios-install" | "denied" | "off" | "on";

/** Turns Web Push on or off in this browser. */
export function PushSettings({ publicKey }: { publicKey: string | null }) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>("loading");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!pushSupported()) return setStatus(isIos() && !isStandalone() ? "ios-install" : "unsupported");
      if (Notification.permission === "denied") return setStatus("denied");
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (alive) setStatus(sub && Notification.permission === "granted" ? "on" : "off");
    })().catch(() => alive && setStatus("unsupported"));
    return () => {
      alive = false;
    };
  }, []);

  if (!publicKey) {
    return <p className="text-sm text-muted">Notifications aren&apos;t set up on this server yet.</p>;
  }

  async function turnOn() {
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setStatus(permission === "denied" ? "denied" : "off");
        return;
      }
      const device = await subscribeThisDevice(publicKey!);
      const res = await savePushDeviceAction(device);
      if (res?.error) {
        toast.error(res.error);
        return;
      }
      toast.success(res?.message ?? "Notifications are on.");
      setStatus("on");
      router.refresh();
    } catch {
      toast.error("Couldn't turn notifications on in this browser.");
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await removeThisDeviceAction(sub.endpoint);
        await sub.unsubscribe().catch(() => false);
      }
      toast.success("Notifications are off for this device.");
      setStatus("off");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const spinner = busy ? <Loader2 className="animate-spin" /> : null;
  switch (status) {
    case "loading":
      return <p className="text-sm text-muted">Checking this browser…</p>;
    case "unsupported":
      return <p className="text-sm text-muted">This browser doesn&apos;t support notifications. Try Chrome, Edge, Firefox or Safari.</p>;
    case "ios-install":
      return (
        <p className="text-sm text-muted" data-testid="push-ios">
          On iPhone and iPad, notifications work in the installed app: tap Share, then Add to Home Screen, open the app from your Home Screen and come back to this page.
        </p>
      );
    case "denied":
      return <p className="text-sm text-muted">Notifications are blocked for this site. Allow them in your browser&apos;s site settings, then reload this page.</p>;
    case "on":
      return (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="flex items-center gap-2 text-ink"><BellRing className="size-4 text-success" /> On for this device.</span>
          <Button variant="secondary" size="sm" onClick={turnOff} disabled={busy}>{spinner ?? <BellOff />} Turn off</Button>
        </div>
      );
    default:
      return (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-muted">Off for this device.</span>
          <Button size="sm" onClick={turnOn} disabled={busy} data-testid="push-on">{spinner ?? <BellRing />} Turn on notifications</Button>
        </div>
      );
  }
}
