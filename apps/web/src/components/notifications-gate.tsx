"use client";

import { BellRing, Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { savePushDeviceAction } from "@/app/account/notifications/actions";
import { Button } from "@/components/ui";
import { browserKind, pushGate, subscribeThisDevice, type BrowserKind } from "@/lib/push-browser";

/** "quiet": the browser never showed its question (some hide it, or show only an icon by the address). */
type GateState = "checking" | "ok" | "ask" | "quiet" | "denied" | "ios-install" | "unsupported" | "error";

/** How long "Turn on notifications" waits for the browser's question before showing the steps instead. */
export const PROMPT_WAIT_MS = 10_000;

const SAVED_KEY = "asr-push-saved";

/**
 * Notifications are required (docs/COMM-HUB.md "Notifications are required"): on the agency's and client accounts'
 * pages, a person whose browser hasn't turned notifications on for the app sees this full screen until it has. There's
 * no way past it: the first time it's two taps (Turn on, then Allow), a blocked site gets the steps to unblock it and
 * "Check again", and an iPhone that hasn't added the app to its Home Screen gets those steps. Once allowed, this
 * device's subscription is saved (again once a session, quietly, so a device removed elsewhere comes back). Never shown
 * in the phone app: the server leaves it out (lib/notifications-gate.ts), and so does the page itself (pushGate) when a
 * request reached the server without the app's user agent.
 */
export function NotificationsGate({ publicKey, me }: { publicKey: string; me: string }) {
  const [state, setState] = useState<GateState>("checking");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [kind, setKind] = useState<BrowserKind>("other");
  const saving = useRef(false);

  /** Permission is granted: make sure this device is subscribed and saved for me. */
  const subscribe = useCallback(async (): Promise<GateState> => {
    if (saving.current) return "checking";
    saving.current = true;
    try {
      const device = await subscribeThisDevice(publicKey);
      const mark = `${me} ${device.endpoint}`;
      if (sessionStorage.getItem(SAVED_KEY) !== mark) {
        const res = await savePushDeviceAction(device);
        if (res?.error) {
          setNote(res.error);
          return "error";
        }
        sessionStorage.setItem(SAVED_KEY, mark);
      }
      setNote(null);
      return "ok";
    } catch {
      setNote("This browser couldn't turn notifications on. Check your connection and try again.");
      return "error";
    } finally {
      saving.current = false;
    }
  }, [publicKey, me]);

  const check = useCallback(async (): Promise<GateState> => {
    const gate = pushGate();
    return gate === "granted" ? subscribe() : gate;
  }, [subscribe]);

  const refresh = useCallback(async () => {
    const next = await check();
    if (next !== "checking") setState(next);
    return next;
  }, [check]);

  useEffect(() => {
    setKind(browserKind(navigator.userAgent, navigator.maxTouchPoints));
    void refresh();
    // Allowed in the browser's settings while this page is open, or the person comes back to it: look again.
    const again = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", again);
    let status: PermissionStatus | null = null;
    void navigator.permissions
      ?.query({ name: "notifications" as PermissionName })
      .then((s) => {
        status = s;
        s.onchange = () => void refresh();
      })
      .catch(() => undefined);
    return () => {
      document.removeEventListener("visibilitychange", again);
      if (status) status.onchange = null;
    };
  }, [refresh]);

  async function turnOn() {
    setBusy(true);
    setNote(null);
    try {
      const asked = Notification.requestPermission();
      let late = false;
      // An answer that comes after the wait still counts (the permission watcher above also picks it up).
      void asked.then((p) => (!late ? undefined : p === "granted" ? subscribe().then((next) => next !== "checking" && setState(next)) : p === "denied" ? setState("denied") : undefined)).catch(() => undefined);
      const permission = await Promise.race([asked, new Promise<"timeout">((r) => setTimeout(() => r("timeout"), PROMPT_WAIT_MS))]);
      late = permission === "timeout";
      if (permission === "timeout") setState("quiet");
      else if (permission === "granted") setState(await subscribe());
      else if (permission === "denied") setState("denied");
      else setNote("Tap Allow when your browser asks.");
    } catch {
      setNote("This browser couldn't turn notifications on. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function checkAgain() {
    setBusy(true);
    try {
      if (state === "quiet") {
        // Still not answered: stay on the steps (the browser may ask again on the next "Turn on").
        const next = await check();
        if (next === "ask") {
          setNote("Notifications still aren't allowed. Follow the steps above, then check again.");
          return;
        }
        if (next !== "checking") setState(next);
        return;
      }
      const next = await refresh();
      // Some browsers only see a changed site setting after a reload.
      if (next === "denied") window.location.reload();
    } finally {
      setBusy(false);
    }
  }

  if (state === "checking" || state === "ok") return null;

  const spinner = busy ? <Loader2 className="animate-spin" /> : null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="notifications-gate-title"
      data-notifications-gate={state}
      className="fixed inset-0 z-[65] flex items-center justify-center overflow-y-auto bg-canvas p-6"
    >
      <div className="w-full max-w-md text-center">
        <span className="mx-auto flex size-16 items-center justify-center rounded-full bg-brand-soft text-brand">
          <BellRing className="size-8" />
        </span>
        <h1 id="notifications-gate-title" className="mt-5 text-xl font-semibold text-ink">
          {state === "ios-install" ? "Add the app to your Home Screen" : state === "unsupported" ? "Open this in another browser" : "Turn on notifications"}
        </h1>
        <p className="mt-2 text-sm text-muted">
          Calls, messages and updates from your team and clients reach you here, even when the app is closed. Notifications
          need to be on to use the app.
        </p>

        {state === "ask" || state === "error" ? (
          <div className="mt-6">
            <Button onClick={state === "ask" ? turnOn : checkAgain} disabled={busy} className="w-full justify-center" data-testid="gate-turn-on">
              {spinner ?? <BellRing />} {state === "ask" ? "Turn on notifications" : "Try again"}
            </Button>
            {state === "ask" ? <p className="mt-3 text-xs text-muted">Then tap Allow when your browser asks.</p> : null}
          </div>
        ) : null}

        {state === "denied" || state === "quiet" ? (
          <div className="mt-6 text-left">
            <p className="text-sm font-medium text-ink">
              {state === "quiet" ? "Your browser didn't ask. To allow notifications:" : "Notifications are blocked for this app. To unblock them:"}
            </p>
            <UnblockSteps kind={kind} />
            <Button onClick={checkAgain} disabled={busy} className="mt-5 w-full justify-center" data-testid="gate-check-again">
              {spinner ?? <RefreshCw />} Check again
            </Button>
            {state === "quiet" ? (
              <Button variant="ghost" onClick={turnOn} disabled={busy} className="mt-2 w-full justify-center" data-testid="gate-ask-again">
                <BellRing /> Ask again
              </Button>
            ) : null}
          </div>
        ) : null}

        {state === "ios-install" ? (
          <ol className="mt-6 list-decimal space-y-2 pl-5 text-left text-sm text-ink" data-testid="gate-ios-steps">
            <li>Tap the Share button at the bottom of Safari.</li>
            <li>Tap Add to Home Screen, then Add.</li>
            <li>Open the app from your Home Screen and sign in. It will ask to turn notifications on.</li>
          </ol>
        ) : null}

        {state === "unsupported" ? (
          <p className="mt-6 text-sm text-ink">
            This browser can&apos;t show notifications (private windows and in-app browsers often can&apos;t). Open this page in
            Chrome, Edge, Firefox or Safari.
          </p>
        ) : null}

        {note ? (
          <p role="alert" className="mt-4 text-sm text-danger">
            {note}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function UnblockSteps({ kind }: { kind: BrowserKind }) {
  const steps: Record<BrowserKind, string[]> = {
    ios: ["Open the Settings app.", "Tap Notifications, then this app.", "Turn on Allow Notifications, then come back here."],
    android: [
      "Tap the icon to the left of the address (or ⋮ → Settings → Site settings).",
      "Tap Permissions → Notifications (or Notifications in Site settings).",
      "Choose Allow, then come back here.",
    ],
    "safari-mac": ["In the menu bar, choose Safari → Settings → Websites.", "Choose Notifications on the left.", "Set this site to Allow."],
    firefox: ["Click the icon to the left of the address.", "Next to Send notifications, remove the block (×).", "Reload the page and choose Allow."],
    chromium: ["Click the icon to the left of the address.", "Choose Site settings (or turn on Notifications right there).", "Set Notifications to Allow."],
    other: ["Open this site's settings in your browser (usually the icon to the left of the address).", "Set Notifications to Allow."],
  };
  return (
    <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-ink" data-testid="gate-unblock-steps">
      {steps[kind].map((s) => (
        <li key={s}>{s}</li>
      ))}
    </ol>
  );
}
