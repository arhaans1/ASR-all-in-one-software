"use client";

import type { CountryCode } from "@asr/core/phone";
import { ArrowLeft, Loader2, Mail, MessageCircle } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { CountryPicker } from "@/components/forms/phone-input";
import { Button, cn, inputClass, Label } from "@/components/ui";
import { sendLoginCodeAction, verifyLoginCodeAction } from "./code-actions";

const RESEND_SECONDS = 60;

/**
 * Sign in with a 6-digit code by email or WhatsApp (docs/ARCHITECTURE.md "Sign-in codes"): ask for a code, then type it.
 * The same answer whether or not the address or number has an account.
 *
 * `lockedEmail`: an invitation's own email (/login?next=/invite/<token>): shown read-only, and the server takes no other.
 */
export function CodeSignIn({ channel, next, lockedEmail }: { channel: "email" | "whatsapp"; next: string; lockedEmail?: string | null }) {
  const whatsapp = channel === "whatsapp";
  const locked = !whatsapp && !!lockedEmail;
  const [step, setStep] = useState<"ask" | "code">("ask");
  const [value, setValue] = useState(locked ? lockedEmail! : "");
  const [country, setCountry] = useState<CountryCode>("IN");
  const [identifier, setIdentifier] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<"send" | "verify" | null>(null);
  const [wait, setWait] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  useEffect(() => {
    if (step === "code") codeRef.current?.focus();
  }, [step]);

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    setBusy("send");
    setError(null);
    setNotice(null);
    const r = await sendLoginCodeAction({ channel, value: locked ? lockedEmail! : step === "code" ? identifier : value, country, next });
    setBusy(null);
    if (!r.ok) {
      setError(r.error);
      const secs = /wait (\d+) second/.exec(r.error)?.[1];
      if (secs) setWait(Number(secs));
      return;
    }
    setIdentifier(r.data.identifier);
    setWait(RESEND_SECONDS);
    if (step === "code") setNotice("We sent a new code. Only the newest one works.");
    setCode("");
    setStep("code");
  }

  async function verify(typed = code) {
    if (busy) return;
    setBusy("verify");
    setError(null);
    setNotice(null);
    const r = await verifyLoginCodeAction({ channel, identifier, code: typed, next });
    if (!r.ok) {
      setBusy(null);
      setError(r.error);
      setCode("");
      codeRef.current?.focus();
      return;
    }
    // A full load, so the new session's cookies are read everywhere.
    window.location.assign(r.data.next);
  }

  if (step === "code") {
    return (
      <form
        className="mt-6 space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void verify();
        }}
      >
        <div className="flex gap-3 rounded-lg border border-line bg-surface-muted px-3 py-2.5 text-sm text-ink">
          {whatsapp ? <MessageCircle className="mt-0.5 size-4 shrink-0 text-brand" /> : <Mail className="mt-0.5 size-4 shrink-0 text-brand" />}
          {locked ? (
            <p className="min-w-0 break-words">
              A 6-digit code is on its way to <b className="font-medium">{identifier}</b> (check spam too). It works once, for 10 minutes.
            </p>
          ) : (
            <p className="min-w-0 break-words">
              If <b className="font-medium">{identifier}</b> {whatsapp ? "is saved for sign-in on an account" : "has an account"}, a 6-digit code is on its way
              {whatsapp ? " on WhatsApp" : " (check spam too)"}. It works once, for 10 minutes.
            </p>
          )}
        </div>
        <div>
          <Label htmlFor="login-code">6-digit code</Label>
          <input
            ref={codeRef}
            id="login-code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]*"
            maxLength={7}
            required
            value={code}
            disabled={busy === "verify"}
            onChange={(e) => {
              const v = e.target.value.replace(/[^0-9]/g, "").slice(0, 6);
              setCode(v);
              if (v.length === 6 && code.length < 6) void verify(v);
            }}
            className={cn(inputClass, "h-11 text-center font-mono text-xl tracking-[0.5em]")}
            placeholder="••••••"
          />
        </div>
        {error ? (
          <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2.5 text-sm text-danger">
            {error}
          </p>
        ) : notice ? (
          <p role="status" className="text-sm text-muted">
            {notice}
          </p>
        ) : null}
        <Button type="submit" className="w-full" disabled={busy !== null || code.length !== 6}>
          {busy === "verify" ? <Loader2 className="animate-spin" /> : null} Continue
        </Button>
        <div className={cn("flex flex-wrap items-center gap-2 text-sm", locked ? "justify-end" : "justify-between")}>
          {locked ? null : (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-muted hover:text-ink hover:underline"
              onClick={() => {
                setStep("ask");
                setError(null);
                setNotice(null);
                setCode("");
              }}
            >
              <ArrowLeft className="size-3.5" /> {whatsapp ? "Different number" : "Different email"}
            </button>
          )}
          <button type="button" className="text-brand hover:underline disabled:cursor-not-allowed disabled:text-muted disabled:no-underline" disabled={wait > 0 || busy !== null} onClick={() => void send()}>
            {wait > 0 ? `Resend in ${wait}s` : "Resend code"}
          </button>
        </div>
      </form>
    );
  }

  return (
    <form className="mt-6 space-y-4" onSubmit={send}>
      {whatsapp ? (
        <div>
          <Label htmlFor="login-phone">WhatsApp number</Label>
          <div className="flex gap-2">
            <CountryPicker country={country} onCountry={setCountry} className={cn(inputClass, "h-9 focus-within:ring-3")} />
            <input
              id="login-phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel-national"
              required
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={country === "IN" ? "98765 43210" : "Phone number"}
              className={cn(inputClass, "h-9 min-w-0 flex-1")}
            />
          </div>
          <p className="mt-1.5 text-xs text-muted">The number saved under My profile → Sign-in &amp; security.</p>
        </div>
      ) : (
        <div>
          <Label htmlFor="login-email">Email ID</Label>
          {locked ? (
            <>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                readOnly
                aria-readonly="true"
                value={lockedEmail!}
                className={cn(inputClass, "h-9 cursor-not-allowed bg-surface-muted text-muted")}
              />
              <p className="mt-1.5 text-xs text-muted">The email your invitation was sent to.</p>
            </>
          ) : (
            <input id="login-email" type="email" autoComplete="email" required placeholder="you@business.com" value={value} onChange={(e) => setValue(e.target.value)} className={cn(inputClass, "h-9")} />
          )}
        </div>
      )}
      {error ? (
        <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2.5 text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button type="submit" className="w-full" disabled={busy !== null || wait > 0}>
        {busy === "send" ? <Loader2 className="animate-spin" /> : null}
        {wait > 0 ? `Wait ${wait}s` : whatsapp ? "Send code on WhatsApp" : "Email me a code"}
      </Button>
    </form>
  );
}
