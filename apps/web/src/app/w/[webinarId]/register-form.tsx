"use client";

import { Loader2 } from "lucide-react";
import { useState, type FormEvent } from "react";

export function RegisterForm({ webinarId, sessions, color }: { webinarId: string; sessions: { iso: string; label: string }[]; color: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/webinars/${webinarId}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(Object.fromEntries(fd)) }).catch(() => null);
    const body = (await res?.json().catch(() => ({}))) as { room?: string; error?: string } | undefined;
    if (res?.ok && body?.room) {
      window.location.href = body.room;
      return;
    }
    setError(body?.error ?? "Couldn't register. Please try again.");
    setBusy(false);
  };
  const cls = "mt-1.5 w-full rounded-xl border border-black/15 bg-white px-3.5 py-2.5 text-[15px] outline-none";
  return (
    <form onSubmit={submit} className="space-y-4">
      <input type="text" name="hp" tabIndex={-1} autoComplete="off" aria-hidden className="absolute -left-[9999px] h-0 w-0 opacity-0" />
      <label className="block text-sm font-medium">Choose a session
        <select name="sessionAt" required className={cls}>{sessions.map((s) => <option key={s.iso} value={s.iso}>{s.label}</option>)}</select>
      </label>
      <label className="block text-sm font-medium">Your name<input name="name" required autoComplete="name" className={cls} /></label>
      <label className="block text-sm font-medium">Email<input name="email" type="email" required autoComplete="email" className={cls} /></label>
      <label className="block text-sm font-medium">WhatsApp number<input name="phone" type="tel" autoComplete="tel" className={cls} /></label>
      {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
      <button disabled={busy} className="inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 font-semibold text-white disabled:opacity-60" style={{ backgroundColor: color }}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : null} Save my seat
      </button>
    </form>
  );
}
