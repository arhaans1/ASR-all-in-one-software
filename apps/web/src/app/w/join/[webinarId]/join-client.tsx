"use client";

import { CalendarClock, Loader2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { browserTracking } from "@/lib/tracker-client";

type Answer = { state?: "early" | "open" | "ended" | "waiting"; url?: string; sessionAt?: string; needEmail?: boolean; register?: string; error?: string };
type View = { kind: "joining" } | { kind: "email"; error?: string } | { kind: "early"; at: string } | { kind: "waiting"; at: string } | { kind: "ended" };

const when = (iso: string) => new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso));

/** Joins in the browser: the signed link or cookie first, the email step otherwise; then off to the room. */
export function JoinClient({ webinarId, token, hasCookie, color, hasPassword, startsAt }: { webinarId: string; token: string | null; hasCookie: boolean; color: string; hasPassword: boolean; startsAt: string | null }) {
  const [view, setView] = useState<View>(token || hasCookie ? { kind: "joining" } : { kind: "email" });
  const [busy, setBusy] = useState(false);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const last = useRef<Record<string, unknown> | null>(null);

  const send = useCallback(
    async (body: Record<string, unknown>) => {
      last.current = body;
      const res = await fetch(`/api/webinars/${webinarId}/join`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, tracking: browserTracking() }) }).catch(() => null);
      const a = ((await res?.json().catch(() => null)) ?? { error: "Couldn't connect. Please try again." }) as Answer;
      if (a.register) return void window.location.assign(a.register);
      if (a.needEmail) return setView({ kind: "email" });
      if (a.error || !a.url) return setView({ kind: "email", error: a.error ?? "Something went wrong. Please try again." });
      // Our own room shows its own countdown and replay; outside rooms open only while the session is on.
      if (a.url.startsWith("/w/room/") || a.state === "open") return void window.location.replace(a.url);
      // On Zoom or Meet, but the host hasn't added the link yet: look again every minute while the page is open.
      if (a.state === "waiting" && a.sessionAt) {
        setView({ kind: "waiting", at: a.sessionAt });
        if (retry.current) clearTimeout(retry.current);
        retry.current = setTimeout(() => void send(token ? { t: token } : { cookie: true }), 60_000);
        return;
      }
      if (a.state === "early" && a.sessionAt) {
        setView({ kind: "early", at: a.sessionAt });
        const wait = new Date(a.sessionAt).getTime() - 15 * 60_000 - Date.now();
        if (retry.current) clearTimeout(retry.current);
        // Check again when the doors open (15 minutes before), if that's within a day.
        if (wait < 86_400_000) retry.current = setTimeout(() => void send(token ? { t: token } : { cookie: true }), Math.max(wait, 5_000) + 1_000);
        return;
      }
      setView({ kind: "ended" });
    },
    [webinarId, token],
  );

  useEffect(() => {
    if (token) void send({ t: token });
    else if (hasCookie) void send({ cookie: true });
    return () => {
      if (retry.current) clearTimeout(retry.current);
    };
  }, [send, token, hasCookie]);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    await send(Object.fromEntries(new FormData(e.currentTarget)));
    setBusy(false);
  };

  const cls = "mt-1.5 w-full rounded-xl border border-black/15 bg-white px-3.5 py-2.5 text-[15px] outline-none focus:border-black/40";
  if (view.kind === "joining")
    return (
      <p className="mt-6 flex items-center gap-2 text-black/70">
        <Loader2 className="size-4 animate-spin" /> Taking you to the webinar…
      </p>
    );
  if (view.kind === "early" || view.kind === "waiting")
    return (
      <div className="mt-6 space-y-4">
        <p className="flex items-start gap-2 text-black/80">
          <CalendarClock className="mt-0.5 size-5 shrink-0" style={{ color }} />
          {view.kind === "waiting" ? (
            <span data-join-waiting>
              The host hasn&apos;t added the webinar join link yet. Please check back shortly before the session starts (<strong>{when(view.at)}</strong>), or keep this page open: you&apos;ll go in once the link is ready.
            </span>
          ) : (
            <span>
              It starts <strong>{when(view.at)}</strong>. Keep this page open and you&apos;ll go in automatically 15 minutes before, or come back with the same link.
            </span>
          )}
        </p>
        <button type="button" onClick={() => last.current && void send(last.current)} className="w-full rounded-xl px-4 py-3 font-semibold text-white" style={{ backgroundColor: color }}>
          Check again
        </button>
      </div>
    );
  if (view.kind === "ended") return <p className="mt-6 text-black/70">This session has ended. Thanks for your interest; look out for the replay or the next session in your messages.</p>;
  return (
    <form onSubmit={submit} className="mt-6 space-y-4">
      <p className="text-black/70">{startsAt ? `${when(startsAt)}. ` : ""}Enter your email to join.</p>
      <input type="text" name="hp" tabIndex={-1} autoComplete="off" aria-hidden className="absolute -left-[9999px] h-0 w-0 opacity-0" />
      <label className="block text-sm font-medium">
        Email
        <input name="email" type="email" required autoComplete="email" className={cls} />
      </label>
      <label className="block text-sm font-medium">
        Name <span className="font-normal text-black/50">(if you haven&apos;t registered)</span>
        <input name="name" autoComplete="name" maxLength={120} className={cls} />
      </label>
      {hasPassword ? (
        <label className="block text-sm font-medium">
          Webinar password <span className="font-normal text-black/50">(if you haven&apos;t registered)</span>
          <input name="password" type="password" maxLength={100} className={cls} />
        </label>
      ) : null}
      {view.error ? <p className="text-sm text-red-600">{view.error}</p> : null}
      <button type="submit" disabled={busy} className="flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 font-semibold text-white disabled:opacity-60" style={{ backgroundColor: color }}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : null} Join the webinar
      </button>
      <noscript>
        <p className="text-sm text-red-600">Turn on JavaScript to join.</p>
      </noscript>
    </form>
  );
}
