"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import type { DataResult } from "@/lib/actions";
import { completeEmbeddedSignupAction, retryWhatsAppRegistrationAction, whatsappChannelStateAction } from "../actions";

/**
 * Meta Embedded Signup (docs/WHATSAPP.md): opens Meta's window with ASR's configuration, where the client
 * picks or creates their business, WhatsApp Business Account and number. Meta tells this page the chosen
 * account and number (a message event) and returns a one-time code; the server swaps it for a token.
 */

type FbLoginResponse = { authResponse?: { code?: string } | null; status?: string };
type Fb = {
  init(o: { appId: string; autoLogAppEvents: boolean; xfbml: boolean; version: string }): void;
  login(cb: (r: FbLoginResponse) => void, o: Record<string, unknown>): void;
};
declare global {
  interface Window {
    FB?: Fb;
    fbAsyncInit?: () => void;
  }
}

const SDK_ID = "facebook-jssdk";

function loadSdk(appId: string, version: string): Promise<Fb> {
  return new Promise((resolve, reject) => {
    if (window.FB) return resolve(window.FB);
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB!);
    };
    if (document.getElementById(SDK_ID)) return;
    const s = document.createElement("script");
    s.id = SDK_ID;
    s.src = "https://connect.facebook.net/en_US/sdk.js";
    s.async = true;
    s.defer = true;
    s.crossOrigin = "anonymous";
    s.onerror = () => reject(new Error("Couldn't load Facebook. Check that nothing (like an ad blocker) blocks connect.facebook.net."));
    document.body.appendChild(s);
  });
}

type Session = { wabaId: string; phoneNumberId: string | null; info: Record<string, string | number | boolean | null> };

/** What Meta's window reported, kept for support: the event and plain ids or step names only (no tokens are sent here). */
function sessionInfo(event: string, data: Record<string, unknown> | undefined): Session["info"] {
  const out: Session["info"] = { event: event.slice(0, 60) };
  for (const [k, v] of Object.entries(data ?? {}).slice(0, 15)) {
    if (typeof v === "string") out[k.slice(0, 40)] = v.slice(0, 200);
    else if (typeof v === "number" || typeof v === "boolean" || v === null) out[k.slice(0, 40)] = v;
  }
  return out;
}

type ConnectInput = Parameters<typeof completeEmbeddedSignupAction>[1];
type SavedNumber = { connected: boolean; address: string | null; registration: string | null };
type Props = {
  appId: string;
  configId: string;
  graphVersion: string;
  replace: boolean;
  existingWaba?: string | null;
  /** Off where a number that also runs in the WhatsApp Business app can't be used (an agency's sign-in codes). */
  allowCoexistence?: boolean;
  /** What finishes the connection, and reads what was saved for this WhatsApp Business Account. */
  connect: (input: ConnectInput) => ReturnType<typeof completeEmbeddedSignupAction>;
  saved: (wabaId: string) => Promise<DataResult<SavedNumber>>;
};

/** A client account's own number (Conversations → Channels). */
export function WhatsAppEmbeddedSignup({ subAccountId, ...props }: { subAccountId: string } & Omit<Props, "connect" | "saved" | "allowCoexistence">) {
  return <EmbeddedSignupCard {...props} connect={(input) => completeEmbeddedSignupAction(subAccountId, input)} saved={() => whatsappChannelStateAction(subAccountId)} />;
}

export function EmbeddedSignupCard({ appId, configId, graphVersion, replace, existingWaba, allowCoexistence = true, connect, saved }: Props) {
  const router = useRouter();
  const [coexistence, setCoexistence] = useState(false);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connected, setConnected] = useState<string | null>(null);
  const code = useRef<string | null>(null);
  const session = useRef<Session | null>(null);
  const finished = useRef(false);

  useEffect(() => {
    loadSdk(appId, graphVersion).catch((e: Error) => setError(e.message));
  }, [appId, graphVersion]);

  // After a connect we show what's actually saved, not just what the request answered: the request can answer
  // slowly, time out or lose its response while the channel was saved (prod, take 3).
  const mounted = useRef(true);
  const shown = useRef(false);
  useEffect(() => () => {
    mounted.current = false;
  }, []);
  const savedChannel = async (): Promise<{ address: string | null; registration: string | null } | null> => {
    try {
      const r = await saved(session.current?.wabaId ?? "");
      return "data" in r && r.data.connected ? r.data : null;
    } catch {
      return null;
    }
  };
  /** Re-check the saved channel every few seconds until it shows up or `ms` passes. */
  const waitForChannel = async (ms: number, stop: () => boolean) => {
    const until = Date.now() + ms;
    while (Date.now() < until && mounted.current && !stop()) {
      const ch = await savedChannel();
      if (ch) return ch;
      await new Promise((r) => window.setTimeout(r, 3_000));
    }
    return null;
  };
  /** Show Connected now, refresh the page's server data, and reload if the refresh didn't swap this card out. */
  const showConnected = (address: string | null, registered: boolean, pendingReason?: string | null) => {
    if (!mounted.current || shown.current) return;
    shown.current = true;
    setConnected(address ?? "your number");
    setError(null);
    if (registered) toast.success(address ? `WhatsApp ${address} connected.` : "WhatsApp connected.");
    else toast.warning(`WhatsApp saved, registration pending: ${pendingReason ?? "we'll finish it automatically."}`, { duration: 12_000 });
    router.refresh();
    window.setTimeout(() => {
      if (mounted.current) window.location.reload();
    }, 5_000);
  };

  // The code (FB.login) and the chosen account + number (message event) can arrive in either order.
  const finish = () => {
    if (finished.current || !code.current || !session.current) return;
    finished.current = true;
    const { info, ...ids } = session.current;
    const input = { code: code.current, ...ids, coexistence, pin, session: info };
    setConnecting(true);
    let answered = false;
    // If the request is slow, start looking for the saved channel while it runs.
    void (async () => {
      await new Promise((r) => window.setTimeout(r, 10_000));
      if (answered) return;
      const ch = await waitForChannel(110_000, () => answered);
      if (ch && !answered) {
        answered = true;
        setConnecting(false);
        showConnected(ch.address, ch.registration !== "pending");
      }
    })();
    void (async () => {
      let r: Awaited<ReturnType<typeof completeEmbeddedSignupAction>> | null = null;
      try {
        r = await connect(input);
      } catch (e) {
        // The request itself failed (network, or the server was cut off). The number may still have been saved.
        console.error("WhatsApp connect failed", e);
      }
      if (answered) return;
      if (r && "data" in r) {
        answered = true;
        setConnecting(false);
        return showConnected(r.data.address, r.data.registered, r.data.pendingReason);
      }
      // An error or no answer: check what was saved before saying it failed.
      const ch = await waitForChannel(r ? 4_000 : 30_000, () => answered);
      if (answered) return;
      answered = true;
      setConnecting(false);
      if (ch) return showConnected(ch.address, ch.registration !== "pending");
      setError(r && "error" in r ? r.error : "The connection didn't finish answering and no number was saved. Connect again and pick the same WhatsApp Business Account.");
      finished.current = false;
      code.current = null;
    })();
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!/^https:\/\/([a-z0-9-]+\.)*facebook\.com$/.test(event.origin)) return;
      let data: { type?: string; event?: string; data?: { phone_number_id?: string; waba_id?: string; current_step?: string; error_message?: string } & Record<string, unknown> };
      try {
        data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (data?.type !== "WA_EMBEDDED_SIGNUP") return;
      if (data.event?.startsWith("FINISH")) {
        // FINISH_ONLY_WABA (and some virtual-number flows) have no phone number id: the server looks it up.
        if (!data.data?.waba_id) {
          setError("Meta finished without a WhatsApp Business Account. Open it again and finish every step.");
          return;
        }
        session.current = { wabaId: data.data.waba_id, phoneNumberId: data.data.phone_number_id || null, info: sessionInfo(data.event, data.data) };
        finishRef.current();
        // FB.login's callback brings the code; say so if it never comes.
        window.setTimeout(() => {
          if (!code.current && !finished.current) setError("Meta finished but didn't send the sign-in code to this page. Allow pop-ups for this site and connect again, picking the same WhatsApp Business Account.");
        }, 20_000);
      } else if (data.event === "CANCEL") {
        setError(data.data?.error_message ? `Meta: ${data.data.error_message}` : `The Facebook window was closed${data.data?.current_step ? ` (at ${data.data.current_step.toLowerCase().replace(/_/g, " ")})` : ""}. Nothing was connected.`);
      } else if (data.event === "ERROR") {
        setError(`Meta: ${data.data?.error_message ?? "something went wrong"}`);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const open = async () => {
    setError(null);
    code.current = null;
    session.current = null;
    finished.current = false;
    setOpening(true);
    try {
      const fb = await loadSdk(appId, graphVersion);
      // FB.login's callback must not be an async function.
      fb.login(
        (response) => {
          setOpening(false);
          const c = response.authResponse?.code;
          if (!c) {
            setError((e) => e ?? (session.current ? "Meta finished but didn't return a sign-in code. Connect again and pick the same WhatsApp Business Account." : "The Facebook window was closed. Nothing was connected."));
            return;
          }
          code.current = c;
          finishRef.current();
        },
        {
          config_id: configId,
          response_type: "code",
          override_default_response_type: true,
          extras: { setup: {}, sessionInfoVersion: "3", ...(coexistence ? { featureType: "whatsapp_business_app_onboarding" } : {}) },
        },
      );
    } catch (e) {
      setOpening(false);
      setError((e as Error).message);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-line p-3">
      <p className="font-medium text-ink">{replace ? "Connect another number with Facebook" : "Quickest: connect with Facebook"}</p>
      <p className="text-muted">Sign in with Facebook and pick (or create) your business, WhatsApp account and number. No Meta app, token or webhook to set up. Meta bills conversations to your WhatsApp account.</p>
      {existingWaba ? (
        <p className="rounded-md bg-surface-muted p-2 text-xs text-muted">In Meta&apos;s window, pick your existing WhatsApp Business Account ({existingWaba}) instead of creating a new one. Meta allows only 2 virtual numbers per business, and each new account uses one up.</p>
      ) : null}
      {allowCoexistence ? (
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={coexistence} onChange={(e) => setCoexistence(e.target.checked)} className="mt-0.5" />
          <span>This number already uses the WhatsApp Business app, and I want to keep using the app on my phone too</span>
        </label>
      ) : null}
      {!coexistence ? (
        <details className="text-xs text-muted">
          <summary className="cursor-pointer">Number already has a two-step verification PIN?</summary>
          <input value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" placeholder="6-digit PIN" className="mt-2 w-36 rounded-md border border-line bg-surface px-2 py-1 text-sm text-ink" autoComplete="off" />
          <span className="mt-1 block">Leave empty for a new number: we set a PIN for you and keep it encrypted.</span>
        </details>
      ) : null}
      {error ? <p className="text-danger">{error}</p> : null}
      {connected ? (
        <p className="font-medium text-success">Connected: {connected}. Loading the number&apos;s details…</p>
      ) : (
        <Button type="button" onClick={open} disabled={opening || connecting}>
          {connecting ? "Connecting…" : opening ? "Waiting for Facebook…" : "Connect with Facebook"}
        </Button>
      )}
      {connecting ? <p className="text-xs text-muted">Finishing the setup with Meta. This can take up to a minute; keep this page open.</p> : null}
    </div>
  );
}

/** "Retry registration" for a number saved as pending (optionally with the number's existing two-step PIN). */
export function RetryWhatsAppRegistration({ subAccountId }: { subAccountId: string }) {
  const router = useRouter();
  const [pin, setPin] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const retry = () =>
    start(async () => {
      setMessage(null);
      const r = await retryWhatsAppRegistrationAction(subAccountId, pin);
      if ("error" in r) return setMessage(r.error);
      if (r.data.registered) toast.success("WhatsApp number registered. You can send messages now.");
      else setMessage(`Still pending: ${r.data.reason ?? "try again later."}`);
      router.refresh();
    });
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" onClick={retry} disabled={pending}>
          {pending ? "Trying…" : "Retry registration"}
        </Button>
        <input value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" placeholder="PIN (optional)" aria-label="Two-step verification PIN" className="w-32 rounded-md border border-line bg-surface px-2 py-1 text-sm text-ink" autoComplete="off" />
      </div>
      <p className="text-xs text-muted">Only enter a PIN if the number already had two-step verification and Meta says the PIN doesn&apos;t match.</p>
      {message ? <p className="text-danger">{message}</p> : null}
    </div>
  );
}
