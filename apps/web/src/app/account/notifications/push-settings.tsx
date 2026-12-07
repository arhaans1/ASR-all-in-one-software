"use client";

import { useEffect, useState } from "react";
import { BellOff, BellRing, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui";
import { removeThisDeviceAction, savePushDeviceAction } from "./actions";

type Status = "loading" | "unsupported" | "ios-install" | "denied" | "off" | "on";

function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
function isIos() {
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/** A short name for this device, from the browser's user agent ("Chrome on Android"). */
export function deviceLabel(ua: string): string {
  const os = /Android/.test(ua) ? "Android" : /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Windows/.test(ua) ? "Windows" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /SamsungBrowser/.test(ua) ? "Samsung Internet" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return os ? `${browser} on ${os}` : browser;
}

function base64UrlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration() {
  return (await navigator.serviceWorker.getRegistration("/")) ?? (await navigator.serviceWorker.register("/sw.js", { scope: "/" }));
}

/** Turns Web Push on or off in this browser. */
export function PushSettings({ publicKey }: { publicKey: string | null }) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>("loading");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
      if (!supported) return setStatus(isIos() && !isStandalone() ? "ios-install" : "unsupported");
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
      const reg = await registration();
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      const key = base64UrlToBytes(publicKey!);
      // A subscription made with another server key can't receive our pushes: replace it.
      const current = sub?.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
      if (sub && current && (current.length !== key.length || current.some((b, i) => b !== key[i]))) {
        await sub.unsubscribe();
        sub = null;
      }
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      const json = sub.toJSON();
      const res = await savePushDeviceAction({ endpoint: sub.endpoint, p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "", label: deviceLabel(navigator.userAgent) });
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
