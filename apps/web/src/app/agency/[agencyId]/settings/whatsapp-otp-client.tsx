"use client";

import type { CountryCode } from "@asr/core/phone";
import { Loader2 } from "lucide-react";
import { useState, useTransition, type FormEvent } from "react";
import { EmbeddedSignupCard } from "@/app/s/[subAccountId]/conversations/channels/whatsapp-embedded";
import { CountryPicker } from "@/components/forms/phone-input";
import { Button, cn, inputClass, Label } from "@/components/ui";
import { connectOtpEmbeddedAction, otpConnectionStateAction, sendOtpTestAction } from "./whatsapp-otp-actions";

/** Embedded Signup for the agency's own number. A number that also runs in the WhatsApp Business app isn't offered. */
export function OtpEmbeddedSignup({ agencyId, ...config }: { agencyId: string; appId: string; configId: string; graphVersion: string; replace: boolean }) {
  return <EmbeddedSignupCard {...config} allowCoexistence={false} connect={(input) => connectOtpEmbeddedAction(agencyId, input)} saved={(wabaId) => otpConnectionStateAction(agencyId, wabaId)} />;
}

/** "Send test OTP": a made-up code from the agency's own number to the phone typed here. */
export function OtpTest({ agencyId, disabled }: { agencyId: string; disabled: boolean }) {
  const [pending, start] = useTransition();
  const [country, setCountry] = useState<CountryCode>("IN");
  const [result, setResult] = useState<{ sent?: string; error?: string } | null>(null);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const phone = String(new FormData(event.currentTarget).get("phone") ?? "").trim();
    if (!phone || pending || disabled) return;
    setResult(null);
    start(async () => {
      const r = await sendOtpTestAction(agencyId, { phone, country }).catch(() => ({ error: "Something went wrong. Please try again." }));
      setResult("data" in r ? { sent: r.data.to } : { error: r.error });
    });
  };

  return (
    <form onSubmit={submit} className="space-y-2 border-t border-line pt-5">
      <Label htmlFor="otp-test">Send a test code</Label>
      <div className="flex max-w-xl flex-wrap gap-2">
        <CountryPicker country={country} onCountry={setCountry} className={cn(inputClass, "h-9 w-auto focus-within:ring-3")} />
        <input id="otp-test" name="phone" type="tel" inputMode="tel" autoComplete="off" required maxLength={40} placeholder="98111 22233" className={cn(inputClass, "h-9 min-w-0 flex-1 basis-40")} />
        <Button type="submit" variant="secondary" disabled={pending || disabled}>
          {pending ? <Loader2 className="animate-spin" /> : null} Send test OTP
        </Button>
      </div>
      <p className="text-xs text-muted">{disabled ? "Available once the number is connected and its template is approved." : "Goes from your number with a made-up code that signs no one in. WhatsApp bills it to your account."}</p>
      {result?.error ? (
        <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
          {result.error}
        </p>
      ) : null}
      {result?.sent ? (
        <p role="status" data-testid="otp-test-sent" className="rounded-lg bg-success/10 px-3 py-2 text-sm text-success">
          WhatsApp took the test code for {result.sent}. It should arrive within a minute.
        </p>
      ) : null}
    </form>
  );
}
