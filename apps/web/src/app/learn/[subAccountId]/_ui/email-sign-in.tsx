"use client";

import { ArrowLeft, Loader2, Mail } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { requestLinkAction, sendPortalCodeAction, verifyPortalCodeAction } from "../actions";

const RESEND_SECONDS = 60;
const input = "mt-1.5 w-full rounded-xl border border-black/15 px-3.5 py-2.5 text-base outline-none focus:border-black/40";
const muted = "text-sm text-[var(--muted)] hover:text-black hover:underline";

/**
 * Signing in to the member portal by email, under "Continue with Google" (docs/COURSES.md "Signing in"): a 6-digit code
 * typed right here, and below it the sign-in link by email as the other way. Used by the sign-in page and the About page's
 * sign-in box alike, on the app's address and on portal domains. The words are the same whoever's email it is.
 */
export function EmailSignIn({ sub, next }: { sub: string; next: string | null }) {
  const [way, setWay] = useState<"code" | "link">("code");
  const [step, setStep] = useState<"ask" | "code">("ask");
  const [email, setEmail] = useState("");
  /** The address the code went to, as the server read it. */
  const [sentTo, setSentTo] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<"send" | "verify" | null>(null);
  const [wait, setWait] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);
  const codeId = useId();

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);
  useEffect(() => {
    if (way === "code" && step === "code") codeRef.current?.focus();
  }, [way, step]);

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    setBusy("send");
    setError(null);
    setNotice(null);
    const r = await sendPortalCodeAction(sub, { email: step === "code" ? sentTo : email }).catch(() => ({ error: "Couldn't send the code. Check your connection and try again." }) as const);
    setBusy(null);
    if (!("ok" in r) || !r.ok) {
      setError(r.error);
      const secs = /wait (\d+) second/.exec(r.error)?.[1];
      if (secs) setWait(Number(secs));
      return;
    }
    setSentTo(r.data.email);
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
    const r = await verifyPortalCodeAction(sub, { email: sentTo, code: typed, next }).catch(() => ({ error: "Couldn't check the code. Check your connection and try again." }) as const);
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

  const divider = (
    <div className="mt-5 flex items-center gap-3 text-[13px] text-[var(--muted)]">
      <span className="h-px flex-1 bg-black/10" /> {way === "code" ? "or get a code by email" : "or get an email link"} <span className="h-px flex-1 bg-black/10" />
    </div>
  );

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
          {emailField}
          {message}
          <Button type="submit" className="w-full" disabled={busy !== null || wait > 0}>
            {busy === "send" ? <Loader2 className="animate-spin" /> : null}
            {wait > 0 ? `Wait ${wait}s` : "Email me a code"}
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
            <Mail className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p className="min-w-0 break-words">
              If <b className="font-medium">{sentTo}</b> has access, a 6-digit code is on its way (check spam too). It works once, for 10 minutes.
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
              <ArrowLeft className="size-3.5" aria-hidden="true" /> Different email
            </button>
            <button type="button" className={cn(muted, "disabled:cursor-not-allowed disabled:no-underline")} disabled={wait > 0 || busy !== null} onClick={() => void send()}>
              {wait > 0 ? `Resend in ${wait}s` : "Resend code"}
            </button>
          </div>
        </form>
      )}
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
    </>
  );
}
