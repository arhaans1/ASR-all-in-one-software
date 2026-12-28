"use client";

import type { CountryCode } from "@asr/core/phone";
import { ArrowLeft, Loader2, Mail, MessageCircle } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CountryPicker } from "@/components/forms/phone-input";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { requestLinkAction, sendPortalCodeAction, sendPortalWhatsAppCodeAction, verifyPortalCodeAction } from "../actions";

type Channel = "email" | "whatsapp";
const RESEND_SECONDS = 60;
const input = "mt-1.5 w-full rounded-xl border border-black/15 px-3.5 py-2.5 text-base outline-none focus:border-black/40";
const muted = "text-sm text-[var(--muted)] hover:text-black hover:underline";

function Divider({ children }: { children: string }) {
  return (
    <div className="mt-5 flex items-center gap-3 text-[13px] text-[var(--muted)]">
      <span className="h-px flex-1 bg-black/10" /> {children} <span className="h-px flex-1 bg-black/10" />
    </div>
  );
}

/**
 * Signing in to the member portal with a 6-digit code, under "Continue with Google": by email, and on WhatsApp too once the
 * platform's number is set (`whatsapp`; docs/COURSES.md "WhatsApp codes"), with an Email / WhatsApp choice like /login's.
 */
export function CodeSignIn({ sub, next, whatsapp }: { sub: string; next: string | null; whatsapp: boolean }) {
  const [channel, setChannel] = useState<Channel>("email");
  if (!whatsapp) return <ChannelSignIn sub={sub} next={next} channel="email" alone />;
  return (
    <>
      <Divider>or get a code by</Divider>
      <div role="group" aria-label="Get your code by" className="mt-4 grid grid-cols-2 gap-1.5 text-sm font-medium">
        {(
          [
            ["email", "Email", Mail],
            ["whatsapp", "WhatsApp", MessageCircle],
          ] as const
        ).map(([c, label, Icon]) => (
          <button
            key={c}
            type="button"
            aria-pressed={channel === c}
            onClick={() => setChannel(c)}
            className={cn(
              "inline-flex h-11 items-center justify-center gap-1.5 rounded-xl border px-2 transition",
              channel === c ? "border-black/40 bg-black/[0.04]" : "border-black/15 text-[var(--muted)] hover:border-black/30",
            )}
          >
            <Icon aria-hidden="true" className="size-4 shrink-0" /> {label}
          </button>
        ))}
      </div>
      {/* Both stay mounted, so switching back keeps what was typed and a code that's on its way. */}
      <div hidden={channel !== "email"}>
        <ChannelSignIn sub={sub} next={next} channel="email" active={channel === "email"} />
      </div>
      <div hidden={channel !== "whatsapp"}>
        <ChannelSignIn sub={sub} next={next} channel="whatsapp" active={channel === "whatsapp"} />
      </div>
    </>
  );
}

/**
 * One way of getting the code (docs/COURSES.md "Signing in"): typed right here, with the sign-in link by email below it as
 * the other way (email only). Used by the sign-in page and the About page's sign-in box alike, on the app's address and on
 * portal domains. The words are the same whoever's email or number it is.
 */
function ChannelSignIn({ sub, next, channel, alone = false, active = true }: { sub: string; next: string | null; channel: Channel; alone?: boolean; active?: boolean }) {
  const whatsapp = channel === "whatsapp";
  const [way, setWay] = useState<"code" | "link">("code");
  const [step, setStep] = useState<"ask" | "code">("ask");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [country, setCountry] = useState<CountryCode>("IN");
  /** The address or number the code went to, as the server read it. */
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<"send" | "verify" | null>(null);
  const [wait, setWait] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);
  const codeId = useId();
  const phoneId = useId();

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  useEffect(() => {
    if (active && way === "code" && step === "code") codeRef.current?.focus();
  }, [active, way, step]);

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    setBusy("send");
    setError(null);
    setNotice(null);
    const again = step === "code";
    const sending = whatsapp ? sendPortalWhatsAppCodeAction(sub, { phone: again ? sentTo : phone, country }) : sendPortalCodeAction(sub, { email: again ? sentTo : email });
    const r = await sending.catch(() => ({ error: "Couldn't send the code. Check your connection and try again." }) as const);
    setBusy(null);
    if (!("ok" in r) || !r.ok) {
      setError(r.error);
      const secs = /wait (\d+) second/.exec(r.error)?.[1];
      if (secs) setWait(Number(secs));
      return;
    }
    setSentTo("phone" in r.data ? r.data.phone : r.data.email);
    setWait(RESEND_SECONDS);
    if (again) setNotice("We sent a new code. Only the newest one works.");
    setCode("");
    setStep("code");
  }

  async function verify(typed = code) {
    if (busy) return;
    setBusy("verify");
    setError(null);
    setNotice(null);
    const r = await verifyPortalCodeAction(sub, { ...(whatsapp ? { phone: sentTo } : { email: sentTo }), code: typed, next }).catch(() => ({ error: "Couldn't check the code. Check your connection and try again." }) as const);
    if (!("ok" in r) || !r.ok) {
      setBusy(null);
      setError(r.error);
      setCode("");
      codeRef.current?.focus();
      return;
    }
    // A full load, so every part of the portal reads the new session.
    window.location.assign(r.data.next);
  }

  const message = error ? (
    <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>
  ) : notice ? (
    <p role="status" className="text-sm text-[var(--muted)]">{notice}</p>
  ) : null;

  const emailField = (
    <label className="block text-sm font-medium">
      Email
      <input name="email" type="email" required maxLength={320} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={input} />
    </label>
  );

  const phoneField = (
    <div>
      <label htmlFor={phoneId} className="block text-sm font-medium">WhatsApp number</label>
      <div className="mt-1.5 flex gap-2">
        <CountryPicker country={country} onCountry={setCountry} className={cn(input, "mt-0 focus-within:border-black/40")} />
        <input
          id={phoneId}
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          required
          maxLength={32}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder={country === "IN" ? "98765 43210" : "Phone number"}
          className={cn(input, "mt-0 min-w-0 flex-1")}
        />
      </div>
    </div>
  );

  // With the Email / WhatsApp choice, the line is above that.
  const divider = alone ? <Divider>{way === "code" ? "or get a code by email" : "or get an email link"}</Divider> : null;

  if (way === "link") {
    return (
      <>
        {divider}
        <ActionForm key="link" action={requestLinkAction.bind(null, sub)} className="mt-5 space-y-3">
          {next ? <input type="hidden" name="next" value={next} /> : null}
          {emailField}
          <SubmitButton className="w-full">Email me a sign-in link</SubmitButton>
        </ActionForm>
        <p className="mt-4 text-center">
          <button type="button" className={muted} onClick={() => setWay("code")}>Use a 6-digit code instead</button>
        </p>
      </>
    );
  }

  return (
    <>
      {divider}
      {step === "ask" ? (
        <form key="ask" className="mt-5 space-y-3" onSubmit={send}>
          {whatsapp ? phoneField : emailField}
          {message}
          <Button type="submit" className="w-full" disabled={busy !== null || wait > 0}>
            {busy === "send" ? <Loader2 className="animate-spin" /> : null}
            {wait > 0 ? `Wait ${wait}s` : whatsapp ? "Send code on WhatsApp" : "Email me a code"}
          </Button>
        </form>
      ) : (
        <form
          key="code"
          className="mt-5 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void verify();
          }}
        >
          <div className="flex gap-3 rounded-xl bg-black/[0.04] px-3 py-2.5 text-sm text-[var(--text-soft)]">
            {whatsapp ? <MessageCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" /> : <Mail className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
            <p className="min-w-0 break-words">
              If <b className="font-medium">{sentTo}</b> has access, a 6-digit code is on its way{whatsapp ? " on WhatsApp" : " (check spam too)"}. It works once, for 10 minutes.
            </p>
          </div>
          <div>
            <label htmlFor={codeId} className="block text-sm font-medium">6-digit code</label>
            <input
              ref={codeRef}
              id={codeId}
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              value={code}
              disabled={busy === "verify"}
              onChange={(e) => {
                const v = e.target.value.replace(/[^0-9]/g, "").slice(0, 6);
                setCode(v);
                if (v.length === 6 && code.length < 6) void verify(v);
              }}
              className={cn(input, "text-center font-mono text-xl tracking-[0.4em]")}
              placeholder="••••••"
            />
          </div>
          {message}
          <Button type="submit" className="w-full" disabled={busy !== null || code.length !== 6}>
            {busy === "verify" ? <Loader2 className="animate-spin" /> : null} Sign in
          </Button>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              className={cn(muted, "inline-flex items-center gap-1")}
              onClick={() => {
                setStep("ask");
                setError(null);
                setNotice(null);
                setCode("");
                // The wait is per address (the server keeps count), so another address can go at once.
                setWait(0);
              }}
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" /> {whatsapp ? "Different number" : "Different email"}
            </button>
            <button type="button" className={cn(muted, "disabled:cursor-not-allowed disabled:no-underline")} disabled={wait > 0 || busy !== null} onClick={() => void send()}>
              {wait > 0 ? `Resend in ${wait}s` : "Resend code"}
            </button>
          </div>
        </form>
      )}
      {whatsapp ? null : (
        <p className="mt-4 text-center">
          <button
            type="button"
            className={muted}
            onClick={() => {
              setError(null);
              setNotice(null);
              setWay("link");
            }}
          >
            Send a sign-in link
          </button>
        </p>
      )}
    </>
  );
}
