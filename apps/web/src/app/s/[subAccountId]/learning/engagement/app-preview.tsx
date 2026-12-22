"use client";

import { APP_HELLO, APP_SANDBOX, appDocument, appEventProblem, appStateProblem, parseAppRequest, SAMPLE_PROGRESS, type AppBoot, type AppReply } from "@asr/core/community-app-runtime";
import { useEffect, useMemo, useRef, useState } from "react";

/**
 * The editor's preview of a mini app (docs/COMMUNITY.md "Mini apps"): the saved code in the same sandbox members get,
 * at phone or desktop width, answering `window.asrApp` here in the browser. Nothing is saved and no one is checked
 * in; the log shows what the app asked for.
 */
export function AppPreview({ code, boot }: { code: { html: string; css: string; js: string }; boot: Omit<AppBoot, "state" | "preview"> }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [width, setWidth] = useState<"phone" | "desktop">("phone");
  const [height, setHeight] = useState(420);
  const [log, setLog] = useState<string[]>([]);
  const [run, setRun] = useState(0);
  const state = useRef<Record<string, unknown>>({});
  const taken = useRef(new Set<number>());
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new run (Restart) or saved code makes a fresh document
  const srcDoc = useMemo(() => appDocument(code, { ...boot, state: {}, preview: true }), [code.html, code.css, code.js, run]);

  useEffect(() => {
    state.current = {};
    setLog([]);
  }, [srcDoc]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (!win || e.source !== win) return;
      const req = parseAppRequest(e.data);
      if (!req) return;
      if (req.op === "resize") return setHeight(Math.min(Math.max(Math.round(req.height), 240), 4000));
      if (taken.current.has(req.id)) return;
      taken.current.add(req.id);
      const reply = (r: Omit<AppReply, "__asrApp" | "id">) => win.postMessage({ __asrApp: 1, id: req.id, ...r } satisfies AppReply, "*");
      const note = (line: string) => setLog((l) => [...l.slice(-49), line]);
      if (req.op === "getState") {
        note("reloadState()");
        return reply({ ok: true, result: state.current });
      }
      if (req.op === "getProgress") {
        note("getProgress() (sample numbers)");
        return reply({ ok: true, result: SAMPLE_PROGRESS });
      }
      if (req.op === "setState") {
        const problem = appStateProblem(req.key, req.value);
        note(`setState("${req.key}") ${problem ? `refused: ${problem}` : "saved"}`);
        if (problem) return reply({ ok: false, error: problem });
        if (req.value === null || req.value === undefined) delete state.current[req.key];
        else state.current[req.key] = req.value;
        return reply({ ok: true, result: true });
      }
      const problem = appEventProblem(req.key, req.payload, boot.allowedEvents);
      note(`${req.key === "checkin" ? "checkin()" : `track("${req.key}")`} ${problem ? `refused: ${problem}` : "recorded"}`);
      if (problem) return reply({ ok: false, error: problem });
      return reply({ ok: true, result: { checkin: req.key === "checkin" ? { ok: true, new: true, points: 0, streak: 1 } : null } });
    };
    window.addEventListener("message", onMessage);
    frame.current?.contentWindow?.postMessage(APP_HELLO, "*");
    return () => window.removeEventListener("message", onMessage);
  }, [boot.allowedEvents]);

  const seg = (on: boolean) => `rounded-md px-3 py-1.5 text-sm ${on ? "bg-white font-semibold text-ink shadow-sm" : "text-muted hover:text-ink"}`;
  return (
    <div className="space-y-3" data-app-preview>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1 rounded-lg bg-black/[0.05] p-1" role="group" aria-label="Preview width">
          <button type="button" className={seg(width === "phone")} aria-pressed={width === "phone"} onClick={() => setWidth("phone")}>
            Phone
          </button>
          <button type="button" className={seg(width === "desktop")} aria-pressed={width === "desktop"} onClick={() => setWidth("desktop")}>
            Desktop
          </button>
        </div>
        <button type="button" className="rounded-lg px-3 py-1.5 text-sm text-brand hover:bg-black/[0.04]" onClick={() => setRun((r) => r + 1)}>
          Restart
        </button>
      </div>
      <div className="overflow-x-auto rounded-xl bg-black/[0.03] p-3">
        <iframe
          ref={frame}
          title="App preview"
          srcDoc={srcDoc}
          sandbox={APP_SANDBOX}
          referrerPolicy="no-referrer"
          className="mx-auto block rounded-lg border border-line bg-white"
          style={{ width: width === "phone" ? 390 : "100%", maxWidth: "100%", height }}
        />
      </div>
      {log.length ? (
        <ol className="max-h-40 overflow-y-auto rounded-lg bg-black/[0.03] p-3 font-mono text-xs text-muted" aria-label="What the app asked for">
          {log.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
