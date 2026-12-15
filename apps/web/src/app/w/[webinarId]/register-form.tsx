"use client";

import { Loader2, Lock, Zap } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useViewerTimeZone } from "@/components/booking/viewer-time-zone";
import { PhoneInput } from "@/components/forms/phone-input";
import { browserTracking, firePixelEvent, identifyVisitor } from "@/lib/tracker-client";

type Session = { iso: string; kind: "instant" | "jit" | "scheduled" };

/**
 * Registration: sessions shown in the visitor's own time zone, watch-now and just-in-time options. The server (and the
 * first render in the browser) show the webinar's own zone, then the browser switches to the visitor's, so the two
 * renders match while hydrating.
 */
export function RegisterForm({ webinarId, sessions, color, hasPassword, serverNow, timeZone, metaEvent = null }: { webinarId: string; sessions: Session[]; color: string; hasPassword: boolean; serverNow: number; timeZone: string; metaEvent?: string | null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tz = useViewerTimeZone(timeZone);
  const [picked, setPicked] = useState(sessions[0]?.iso ?? "");
  const skew = useMemo(() => serverNow - Date.now(), [serverNow]);
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() + skew), 15_000);
    return () => clearInterval(id);
  }, [skew]);

  const label = (s: Session) => {
    if (s.kind === "instant") return "Watch now — starts as soon as you register";
    const at = new Date(s.iso);
    const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: tz }).format(at);
    if (s.kind === "jit") return `Starting soon — in ${Math.max(1, Math.round((at.getTime() - now) / 60_000))} minutes (${time})`;
    return new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZone: tz }).format(at);
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const chosen = sessions.find((s) => s.iso === picked);
    // "Watch now" starts at the moment they register.
    if (chosen?.kind === "instant") fd.set("sessionAt", new Date(Math.floor((Date.now() + skew) / 1000) * 1000).toISOString());
    fd.set("timezone", tz);
    setBusy(true);
    setError(null);
    const tracking = browserTracking();
    const res = await fetch(`/api/webinars/${webinarId}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...Object.fromEntries(fd), tracking }) }).catch(() => null);
    const body = (await res?.json().catch(() => ({}))) as { room?: string; error?: string; eventId?: string; am?: unknown; ak?: unknown } | undefined;
    if (res?.ok && body?.room) {
      // The browser copy of the server's CompleteRegistration: the person (advanced matching) and the same event id, so
      // Meta counts it once. A moment for the Pixel to send it before the room opens.
      if (metaEvent) {
        identifyVisitor(body.am, body.ak);
        firePixelEvent(metaEvent, body.eventId ?? tracking.event_id);
        await new Promise((r) => setTimeout(r, 300));
      }
      window.location.href = body.room;
      return;
    }
    setError(body?.error ?? "Couldn't register. Please try again.");
    setBusy(false);
  };
  const cls = "mt-1.5 w-full rounded-xl border border-black/15 bg-white px-3.5 py-2.5 text-[15px] outline-none focus:border-black/40";
  return (
    <form onSubmit={submit} className="space-y-4">
      <input type="text" name="hp" tabIndex={-1} autoComplete="off" aria-hidden className="absolute -left-[9999px] h-0 w-0 opacity-0" />
      <fieldset>
        <legend className="text-sm font-medium">Choose a time</legend>
        <div className="mt-1.5 space-y-2">
          {sessions.slice(0, 8).map((s) => (
            <label key={s.iso} className="flex cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2.5 text-[15px] has-[:checked]:border-current" style={picked === s.iso ? { color, borderColor: color, backgroundColor: `${color}0d` } : undefined}>
              <input type="radio" name="sessionAt" value={s.iso} checked={picked === s.iso} onChange={() => setPicked(s.iso)} className="accent-current" />
              <span className="flex-1 text-black">{label(s)}</span>
              {s.kind !== "scheduled" ? <Zap className="size-4" /> : null}
            </label>
          ))}
        </div>
        {tz ? <p className="mt-1.5 text-xs text-black/50">Times are in your time zone ({tz.replace(/_/g, " ")}).</p> : null}
      </fieldset>
      <label className="block text-sm font-medium">Your name<input name="name" required autoComplete="name" className={cls} /></label>
      <label className="block text-sm font-medium">Email<input name="email" type="email" required autoComplete="email" className={cls} /></label>
      <PhoneInput id="wr-phone" label="WhatsApp number" inputClassName={cls} />
      {hasPassword ? (
        <label className="block text-sm font-medium">
          <span className="inline-flex items-center gap-1"><Lock className="size-3.5" /> Webinar password</span>
          <input name="password" type="password" required autoComplete="off" className={cls} />
        </label>
      ) : null}
      {error ? <p role="alert" className="text-sm text-red-600">{error}</p> : null}
      <button disabled={busy || !picked} className="inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 font-semibold text-white disabled:opacity-60" style={{ backgroundColor: color }}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : null} {sessions.find((s) => s.iso === picked)?.kind === "instant" ? "Watch now" : "Save my seat"}
      </button>
    </form>
  );
}
