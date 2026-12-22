"use client";

import { APP_HELLO, APP_SANDBOX, appDocument, appEventProblem, appStateProblem, parseAppRequest, type AppBoot, type AppReply } from "@asr/core/community-app-runtime";
import { Maximize2, Minimize2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { appEventAction, appProgressAction, appStateAction, appStateReloadAction } from "../../apps/actions";

type Checkin = { ok?: boolean; new?: boolean; points?: number; streak?: number; reason?: string } | null;

/** At most this many requests a minute from one open app (the portal's functions cap state and events again). */
const PER_MINUTE = 120;

/**
 * A member's mini app (docs/COMMUNITY.md "Mini apps"): the team's code in a sandboxed iframe (scripts only, never
 * same-origin), answering its `window.asrApp` requests through the portal's actions. The frame grows with the app's
 * content; on a phone "Full screen" gives it the whole screen. The same frame runs in the community and inside courses.
 */
export function AppFrame({
  sub,
  code,
  boot,
  title,
}: {
  sub: string;
  code: { html: string; css: string; js: string };
  boot: AppBoot;
  title: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(480);
  const [full, setFull] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const sent = useRef<number[]>([]);
  /** Requests taken already: the app sends its waiting ones again when it hears we're listening. */
  const taken = useRef(new Set<number>());
  // The document changes only with a new version of the app (not with the member's own saves).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- boot.state is the state at load; the app keeps its own copy after that
  const srcDoc = useMemo(() => appDocument(code, boot), [boot.app.id, boot.app.version]);

  const notify = useCallback((text: string) => {
    setToast(text);
    window.setTimeout(() => setToast((t) => (t === text ? null : t)), 3500);
  }, []);

  useEffect(() => {
    const allowed = boot.allowedEvents;
    const onMessage = async (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (!win || e.source !== win) return;
      const req = parseAppRequest(e.data);
      if (!req) return;
      if (req.op === "resize") {
        setHeight(Math.min(Math.max(Math.round(req.height), 240), 20_000));
        return;
      }
      if (taken.current.has(req.id)) return;
      taken.current.add(req.id);
      const reply = (r: Omit<AppReply, "__asrApp" | "id">) => win.postMessage({ __asrApp: 1, id: req.id, ...r } satisfies AppReply, "*");
      const now = Date.now();
      sent.current = sent.current.filter((t) => now - t < 60_000);
      if (sent.current.length >= PER_MINUTE) return reply({ ok: false, error: "Too many requests. Wait a moment and try again." });
      sent.current.push(now);
      if (req.op === "getState") {
        const r = await appStateReloadAction(sub, boot.app.id).catch(() => null);
        return reply(r?.ok ? { ok: true, result: r.result ?? {} } : { ok: false, error: r && !r.ok ? r.error : "That didn't work. Try again." });
      }
      if (req.op === "getProgress") {
        const r = await appProgressAction(sub, boot.app.id).catch(() => null);
        return reply(r?.ok ? { ok: true, result: r.result } : { ok: false, error: r && !r.ok ? r.error : "That didn't work. Try again." });
      }
      if (req.op === "setState") {
        const problem = appStateProblem(req.key, req.value);
        if (problem) return reply({ ok: false, error: problem });
        const r = await appStateAction(sub, boot.app.id, req.key, req.value ?? null).catch(() => null);
        return reply(r?.ok ? { ok: true, result: true } : { ok: false, error: r && !r.ok ? r.error : "That didn't work. Try again." });
      }
      const problem = appEventProblem(req.key, req.payload, allowed);
      if (problem) return reply({ ok: false, error: problem });
      const r = await appEventAction(sub, boot.app.id, req.key, req.payload ?? {}).catch(() => null);
      if (!r?.ok) return reply({ ok: false, error: r && !r.ok ? r.error : "That didn't work. Try again." });
      const checkin = (r.result?.checkin ?? null) as Checkin;
      if (checkin?.ok && checkin.new) notify(`Checked in${checkin.points ? ` · +${checkin.points} ${checkin.points === 1 ? "point" : "points"}` : ""}${checkin.streak && checkin.streak > 1 ? ` · ${checkin.streak}-day streak` : ""}`);
      return reply({ ok: true, result: r.result });
    };
    window.addEventListener("message", onMessage);
    frame.current?.contentWindow?.postMessage(APP_HELLO, "*");
    return () => window.removeEventListener("message", onMessage);
  }, [sub, boot.app.id, boot.allowedEvents, notify]);

  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [full]);

  return (
    <div
      data-app-frame={boot.app.slug}
      className={
        full
          ? "fixed inset-0 z-50 flex flex-col bg-[var(--surface,#fff)] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
          : "relative overflow-hidden rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)]"
      }
    >
      <div className={`flex min-h-11 items-center gap-2 border-b border-[var(--border)] px-3 ${full ? "justify-between" : "justify-end"}`}>
        {full ? <p className="min-w-0 truncate text-sm font-semibold text-[var(--text)]">{title}</p> : null}
        <button
          type="button"
          onClick={() => setFull((f) => !f)}
          aria-pressed={full}
          className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-[var(--radius-control,12px)] px-2.5 text-sm font-medium text-[var(--link)] hover:bg-[var(--surface-alt)] focus-visible:outline-2 focus-visible:outline-[var(--primary)]"
        >
          {full ? <Minimize2 className="size-4" aria-hidden="true" /> : <Maximize2 className="size-4" aria-hidden="true" />}
          {full ? "Close" : "Full screen"}
        </button>
      </div>
      <iframe
        ref={frame}
        title={title}
        srcDoc={srcDoc}
        sandbox={APP_SANDBOX}
        referrerPolicy="no-referrer"
        allow="fullscreen; clipboard-write"
        className={full ? "w-full flex-1 border-0 bg-transparent" : "block w-full border-0 bg-transparent"}
        style={full ? undefined : { height }}
      />
      {toast ? (
        <div role="status" className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-3">
          <span className="rounded-full bg-[var(--text,#0b0b10)] px-4 py-2 text-sm font-semibold text-[var(--surface,#fff)] shadow-lg">{toast}</span>
        </div>
      ) : null}
    </div>
  );
}
