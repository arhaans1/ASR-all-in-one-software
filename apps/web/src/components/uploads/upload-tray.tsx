"use client";

import { bytesLabel } from "@asr/core/file-types";
import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp, Loader2, Pause, Play, RotateCw, Upload, WifiOff, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { cn } from "@/components/ui/cn";
import { cancelUploadRow, chooseAgain, clearUploads, pauseAll, pauseUpload, resumeAll, resumeUpload, startUploads, subscribeUploads, uploadsNow, uploadsOnServer, type UploadRow } from "@/lib/upload-store";

/** "about 3 min left". */
export function timeLeft(seconds: number | null): string {
  if (seconds === null) return "";
  if (seconds < 10) return "a few seconds left";
  if (seconds < 60) return `${Math.ceil(seconds / 10) * 10} sec left`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${minutes} min left`;
  const hours = Math.floor(minutes / 60);
  return `about ${hours} h${minutes % 60 ? ` ${minutes % 60} min` : ""} left`;
}

/** Rows drawn at once: a big folder has thousands, and the ones being sent come first anyway. */
const SHOWN = 100;
const ORDER: Record<UploadRow["status"], number> = { uploading: 0, finishing: 0, offline: 1, choose: 2, error: 3, paused: 4, waiting: 5, done: 6, skipped: 7 };

/**
 * The upload tray (docs/R2.md "Uploading"), on every CRM page: what's going up, with each file's and the total progress
 * and the time left. Uploads carry on while people move around the CRM.
 */
export function UploadTray({ me }: { me: string }) {
  const s = useSyncExternalStore(subscribeUploads, uploadsNow, uploadsOnServer);
  const [open, setOpen] = useState(true);
  const pick = useRef<HTMLInputElement>(null);
  useEffect(() => void startUploads(me), [me]);
  // Everything went up: out of the way after a moment, so it doesn't cover the page. Anything that needs a look stays.
  const settled = !s.checking && s.rows.length > 0 && s.rows.every((r) => r.status === "done" || r.status === "skipped");
  useEffect(() => {
    if (!settled) return;
    const timer = window.setTimeout(clearUploads, 6000);
    return () => window.clearTimeout(timer);
  }, [settled]);
  if (!s.rows.length && !s.checking) return null;

  const choose = s.rows.filter((r) => r.status === "choose").length;
  const paused = s.rows.filter((r) => r.status === "paused").length;
  const busy = s.active > 0;
  const offline = busy && !s.rows.some((r) => r.status === "uploading" || r.status === "finishing");
  const plural = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
  const title = s.checking
    ? "Getting the folders ready…"
    : offline
      ? "Waiting for the connection"
      : busy
        ? `Uploading ${plural(s.active)}`
        : paused
          ? `${plural(paused)} paused`
          : s.failed
            ? `${plural(s.failed)} didn't upload`
            : s.done
              ? `${plural(s.done)} uploaded`
              : `${plural(choose)} not finished`;
  const rows = [...s.rows].sort((a, b) => ORDER[a.status] - ORDER[b.status]);
  return (
    <section
      aria-label="Uploads"
      data-testid="upload-tray"
      className="fixed inset-x-2 bottom-[calc(0.5rem+var(--bottom-tabs,0px))] z-40 overflow-hidden rounded-xl border border-line bg-surface text-ink shadow-lg sm:inset-x-auto sm:right-4 sm:bottom-[calc(1rem+var(--bottom-tabs,0px))] sm:w-96"
    >
      <header className="flex items-center gap-2 border-b border-line px-3 py-2">
        {busy || s.checking ? <Loader2 className="size-4 shrink-0 animate-spin text-brand" aria-hidden /> : s.failed || choose ? <AlertCircle className="size-4 shrink-0 text-warning" aria-hidden /> : <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" role="status">
            {title}
          </p>
          {busy ? (
            <p className="truncate text-xs text-muted tabular-nums" data-testid="upload-total">
              {s.percent}% · {bytesLabel(s.sent)} of {bytesLabel(s.size)}
              {s.secondsLeft !== null ? ` · ${timeLeft(s.secondsLeft)}` : ""}
            </p>
          ) : null}
        </div>
        {busy ? <TrayButton label="Pause all" onClick={pauseAll} icon={<Pause />} /> : paused ? <TrayButton label="Resume all" onClick={resumeAll} icon={<Play />} /> : null}
        <TrayButton label={open ? "Hide the files" : "Show the files"} onClick={() => setOpen(!open)} icon={open ? <ChevronDown /> : <ChevronUp />} />
        {!busy && !paused && !choose ? <TrayButton label="Close" onClick={clearUploads} icon={<X />} /> : null}
      </header>
      {busy ? <Bar percent={s.percent} label="All uploads" className="rounded-none" /> : null}
      {choose && open ? (
        <div className="flex items-center gap-2 border-b border-line bg-warning/10 px-3 py-2 text-xs">
          <p className="min-w-0 flex-1">The page closed before {choose === 1 ? "this file" : "these files"} finished. Choose {choose === 1 ? "it" : "them"} again to carry on where {choose === 1 ? "it" : "they"} stopped.</p>
          <button type="button" className="inline-flex shrink-0 items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 font-medium hover:bg-surface-muted" onClick={() => pick.current?.click()}>
            <Upload className="size-3.5" aria-hidden /> Choose
          </button>
          <input
            ref={pick}
            type="file"
            multiple
            className="hidden"
            aria-label="Choose the files again"
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = "";
              void chooseAgain(files).then((others) => others.length && toast.error(`${others.join(", ")}: not the same file as before, so it can't carry on. Upload it as a new file.`));
            }}
          />
        </div>
      ) : null}
      {open ? (
        <ul className="max-h-72 divide-y divide-line overflow-y-auto">
          {rows.slice(0, SHOWN).map((r) => (
            <Row key={r.id} row={r} />
          ))}
          {rows.length > SHOWN ? <li className="px-3 py-2 text-xs text-muted">and {rows.length - SHOWN} more</li> : null}
        </ul>
      ) : null}
    </section>
  );
}

function Row({ row: r }: { row: UploadRow }) {
  const percent = r.size ? Math.min(99, Math.floor((r.sent / r.size) * 100)) : 0;
  const text = {
    waiting: "Waiting",
    uploading: `${percent}% of ${bytesLabel(r.size)}`,
    offline: "Connection lost. It carries on by itself.",
    paused: `Paused at ${percent}%`,
    finishing: "Checking the file…",
    done: `Uploaded · ${bytesLabel(r.size)}`,
    error: r.error ?? "It didn't upload.",
    skipped: "Already there",
    choose: `Stopped at ${percent}%`,
  }[r.status];
  const moving = r.status === "uploading" || r.status === "finishing";
  return (
    <li className="px-3 py-2" data-upload={r.name} data-status={r.status}>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm" title={r.folder ? `${r.folder}/${r.name}` : r.name}>
            {r.folder ? <span className="text-muted">{r.folder}/</span> : null}
            {r.name}
          </p>
          <p className={cn("text-xs tabular-nums", r.status === "error" ? "text-danger" : "text-muted")}>
            {r.status === "offline" ? <WifiOff className="mr-1 inline size-3" aria-hidden /> : null}
            {text}
          </p>
        </div>
        {r.status === "uploading" || r.status === "waiting" ? <TrayButton label={`Pause ${r.name}`} onClick={() => pauseUpload(r.id)} icon={<Pause />} /> : null}
        {r.status === "paused" ? <TrayButton label={`Resume ${r.name}`} onClick={() => resumeUpload(r.id)} icon={<Play />} /> : null}
        {r.status === "error" || r.status === "offline" ? <TrayButton label={`Try ${r.name} again`} onClick={() => resumeUpload(r.id)} icon={<RotateCw />} /> : null}
        {r.status === "done" ? <CheckCircle2 className="size-4 shrink-0 text-success" aria-label="Uploaded" /> : r.status !== "finishing" ? <TrayButton label={`Cancel ${r.name}`} onClick={() => cancelUploadRow(r.id)} icon={<X />} /> : null}
      </div>
      {moving ? <Bar percent={r.status === "finishing" ? 100 : percent} label={r.name} className="mt-1.5" /> : null}
    </li>
  );
}

function Bar({ percent, label, className }: { percent: number; label: string; className?: string }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className={cn("h-1 overflow-hidden rounded-full bg-surface-muted", className)}>
      <div className="h-full bg-brand transition-[width]" style={{ width: `${percent}%` }} />
    </div>
  );
}

function TrayButton({ label, onClick, icon }: { label: string; onClick: () => void; icon: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className="grid size-7 shrink-0 place-items-center rounded-md text-muted hover:bg-surface-muted hover:text-ink [&>svg]:size-4">
      {icon}
    </button>
  );
}
