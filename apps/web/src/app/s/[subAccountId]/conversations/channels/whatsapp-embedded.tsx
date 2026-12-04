"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui";
import { completeEmbeddedSignupAction } from "../actions";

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

type Session = { wabaId: string; phoneNumberId: string };

export function WhatsAppEmbeddedSignup({ subAccountId, appId, configId, graphVersion, replace }: { subAccountId: string; appId: string; configId: string; graphVersion: string; replace: boolean }) {
  const router = useRouter();
  const [coexistence, setCoexistence] = useState(false);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [pending, start] = useTransition();
  const code = useRef<string | null>(null);
  const session = useRef<Session | null>(null);
  const finished = useRef(false);

  useEffect(() => {
    loadSdk(appId, graphVersion).catch((e: Error) => setError(e.message));
  }, [appId, graphVersion]);

  // The code (FB.login) and the chosen account + number (message event) can arrive in either order.
  const finish = () => {
    if (finished.current || !code.current || !session.current) return;
    finished.current = true;
    const input = { code: code.current, ...session.current, coexistence, pin };
    start(async () => {
      const r = await completeEmbeddedSignupAction(subAccountId, input);
      if ("error" in r) {
        setError(r.error);
        finished.current = false;
        code.current = null;
        return;
      }
      toast.success(`WhatsApp ${r.data.address} connected.`);
      router.refresh();
    });
  };
  const finishRef = useRef(finish);
  finishRef.current = finish;

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!/^https:\/\/([a-z0-9-]+\.)*facebook\.com$/.test(event.origin)) return;
      let data: { type?: string; event?: string; data?: { phone_number_id?: string; waba_id?: string; current_step?: string; error_message?: string } };
      try {
        data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (data?.type !== "WA_EMBEDDED_SIGNUP") return;
      if (data.event?.startsWith("FINISH")) {
        if (!data.data?.waba_id || !data.data?.phone_number_id) {
          setError("Meta finished without a phone number. Open it again and add or pick a number in the last step.");
          return;
        }
        session.current = { wabaId: data.data.waba_id, phoneNumberId: data.data.phone_number_id };
        finishRef.current();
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
            if (!session.current) setError((e) => e ?? "The Facebook window was closed. Nothing was connected.");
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
      <label className="flex items-start gap-2">
        <input type="checkbox" checked={coexistence} onChange={(e) => setCoexistence(e.target.checked)} className="mt-0.5" />
        <span>This number already uses the WhatsApp Business app, and I want to keep using the app on my phone too</span>
      </label>
      {!coexistence ? (
        <details className="text-xs text-muted">
          <summary className="cursor-pointer">Number already has a two-step verification PIN?</summary>
          <input value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" placeholder="6-digit PIN" className="mt-2 w-36 rounded-md border border-line bg-surface px-2 py-1 text-sm text-ink" autoComplete="off" />
          <span className="mt-1 block">Leave empty for a new number: we set a PIN for you and keep it encrypted.</span>
        </details>
      ) : null}
      {error ? <p className="text-danger">{error}</p> : null}
      <Button type="button" onClick={open} disabled={opening || pending}>
        {pending ? "Connecting…" : opening ? "Waiting for Facebook…" : "Connect with Facebook"}
      </Button>
    </div>
  );
}
