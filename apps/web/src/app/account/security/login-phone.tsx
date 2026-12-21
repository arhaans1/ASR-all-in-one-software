"use client";

import type { CountryCode } from "@asr/core/phone";
import { Loader2, MessageCircle, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CountryPicker } from "@/components/forms/phone-input";
import { Button, cn, inputClass, Label } from "@/components/ui";
import { confirmLoginPhoneAction, removeLoginPhoneAction, sendLoginPhoneCodeAction } from "./actions";

/**
 * My profile → Sign-in & security → Sign in with WhatsApp (docs/ARCHITECTURE.md "Sign-in codes"): the number codes go
 * to. Saved only after the code sent to it is typed back; one person per number.
 */
export function LoginPhone({ phone, viewingAs }: { phone: string | null; viewingAs: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState(!phone);
  const [country, setCountry] = useState<CountryCode>("IN");
  const [value, setValue] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const run = async <T,>(fn: () => Promise<{ ok: true; data: T } | { ok?: false; error: string }>, then: (data: T) => void) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    const r = await fn();
    setBusy(false);
    if (!r.ok) setError(r.error);
    else then(r.data);
  };

  return (
    <div className="space-y-4">
      {phone && !editing ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="flex items-center gap-2 text-sm text-ink">
            <MessageCircle className="size-4 text-brand" /> <span className="font-medium">{phone}</span>
          </p>
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" disabled={viewingAs || busy} onClick={() => setEditing(true)}>
              Change number
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={viewingAs || busy}
              onClick={() => {
                if (!confirm("Stop signing in with WhatsApp codes on this number?")) return;
                void run(() => removeLoginPhoneAction(), () => {
                  setMessage("WhatsApp sign-in is off.");
                  setEditing(true);
                  router.refresh();
                });
              }}
            >
              <Trash2 /> Remove
            </Button>
          </div>
        </div>
      ) : pending ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => confirmLoginPhoneAction({ phone: pending, code }), () => {
              setPending(null);
              setCode("");
              setValue("");
              setEditing(false);
              setMessage(`Saved. You can now sign in with a WhatsApp code sent to ${pending}.`);
              router.refresh();
            });
          }}
        >
          <p className="text-sm text-muted">
            We sent a 6-digit code on WhatsApp to <b className="font-medium text-ink">{pending}</b>. Type it here to save the number.
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-40">
              <Label htmlFor="login-phone-code">6-digit code</Label>
              <input
                id="login-phone-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                required
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                className={cn(inputClass, "h-9 text-center font-mono tracking-[0.3em]")}
              />
            </div>
            <Button type="submit" disabled={busy || code.length !== 6}>
              {busy ? <Loader2 className="animate-spin" /> : null} Save number
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setPending(null)}>
              Back
            </Button>
          </div>
        </form>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => sendLoginPhoneCodeAction({ phone: value, country }), (d) => setPending(d.phone));
          }}
        >
          <div>
            <Label htmlFor="login-phone-number">WhatsApp number</Label>
            <div className="flex max-w-md gap-2">
              <CountryPicker country={country} onCountry={setCountry} className={cn(inputClass, "h-9 focus-within:ring-3")} />
              <input
                id="login-phone-number"
                type="tel"
                inputMode="tel"
                autoComplete="tel-national"
                required
                disabled={viewingAs}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder={country === "IN" ? "98765 43210" : "Phone number"}
                className={cn(inputClass, "h-9 min-w-0 flex-1")}
              />
            </div>
          </div>
          <div className="flex gap-2">
            <Button type="submit" disabled={viewingAs || busy || !value.trim()}>
              {busy ? <Loader2 className="animate-spin" /> : null} Send code on WhatsApp
            </Button>
            {phone ? (
              <Button variant="ghost" disabled={busy} onClick={() => setEditing(false)}>
                Cancel
              </Button>
            ) : null}
          </div>
        </form>
      )}
      {error ? (
        <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2.5 text-sm text-danger">
          {error}
        </p>
      ) : message ? (
        <p role="status" className="text-sm text-success">
          {message}
        </p>
      ) : null}
    </div>
  );
}
