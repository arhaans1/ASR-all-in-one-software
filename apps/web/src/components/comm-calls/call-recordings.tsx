"use client";

import { formatCallDuration, formatCue, type CallRecordingEntry, type CallTranscript } from "@asr/core/comm-calls-client";
import { ChevronDown, Mic, RotateCw, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, Button, Card, cn, EmptyState } from "@/components/ui";
import { callTranscriptAction, retryCallTranscriptAction, setCallRecordingAutoAction } from "./actions";

/**
 * The Call Recordings tab of a client's chat (docs/COMM-HUB.md "Call recordings"): recorded calls newest first, each
 * with a player and its transcript. Only the agency's team gets here, and only its rows come out of the database (RLS).
 */

// The same clock as the chat's times (India), so the server and the browser agree.
const WHEN = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
const LOOK_AGAIN_MS = 8000;

export function CallRecordings({ agencyId, client, entries, settings, search, action, newestHref, olderHref }: {
  agencyId: string;
  client: string;
  entries: CallRecordingEntry[];
  settings: { auto: boolean; canChange: boolean } | null;
  search: string | null;
  action: string;
  newestHref: string | null;
  olderHref: string | null;
}) {
  const router = useRouter();
  const waiting = entries.some((e) => e.transcriptStatus !== "ready" && e.transcriptStatus !== "failed");
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => document.visibilityState === "visible" && router.refresh(), LOOK_AGAIN_MS);
    return () => clearInterval(t);
  }, [waiting, router]);
  return (
    <div className="mx-auto max-w-3xl space-y-3" data-comm-slot="recordings">
      {settings ? <AutoRecord agencyId={agencyId} auto={settings.auto} canChange={settings.canChange} /> : null}
      {entries.length || search ? (
        <form action={action} role="search" className="relative">
          <input type="hidden" name="c" value={client} />
          <input type="hidden" name="tab" value="recordings" />
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <input type="search" name="rq" defaultValue={search ?? ""} maxLength={200} placeholder="Search what was said, or a name" aria-label="Search recordings" className="h-10 w-full rounded-lg border border-line bg-surface pr-3 pl-9 text-sm text-ink placeholder:text-subtle focus:border-brand focus:outline-none" />
        </form>
      ) : null}
      {newestHref ? <Link href={newestHref} className="text-sm font-medium text-brand hover:underline">Back to the newest</Link> : null}
      {entries.length ? (
        <ul className="space-y-3">
          {entries.map((e) => (
            <Recording key={e.id} entry={e} search={search} />
          ))}
        </ul>
      ) : (
        <EmptyState icon={Mic} title={search ? "Nothing found" : "No recordings yet"}>
          {search ? "No recorded call matches that." : "Recorded calls with this client show here, with what was said. Only your team sees them."}
        </EmptyState>
      )}
      {olderHref ? <Link href={olderHref} className="block text-center text-sm font-medium text-brand hover:underline">Older recordings</Link> : null}
    </div>
  );
}

function AutoRecord({ agencyId, auto, canChange }: { agencyId: string; auto: boolean; canChange: boolean }) {
  const [on, setOn] = useState(auto);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <Card className="p-3 sm:p-4">
      <label className="flex items-start gap-3">
        <input
          type="checkbox"
          role="switch"
          checked={on}
          disabled={!canChange || pending}
          onChange={(e) => {
            const next = e.target.checked;
            setOn(next);
            setError(null);
            start(async () => {
              const r = await setCallRecordingAutoAction(agencyId, next);
              if (!r.ok) {
                setOn(!next);
                setError(r.error);
              }
            });
          }}
          className="mt-0.5 size-4 accent-brand"
        />
        <span className="min-w-0 text-sm">
          <span className="font-medium text-ink">Record client calls automatically</span>
          <span className="block text-muted">
            For all your agency&apos;s clients. Everyone on the call sees that it&apos;s being recorded; only your team can open recordings.
            {canChange ? "" : " The agency's owner or a team manager can change this."}
          </span>
        </span>
      </label>
      {error ? <p role="alert" className="mt-2 text-sm text-danger">{error}</p> : null}
    </Card>
  );
}

const STATUS = {
  waiting: { label: "Recording…", tone: "danger" },
  pending: { label: "Processing", tone: "neutral" },
  processing: { label: "Processing", tone: "neutral" },
  ready: { label: "Ready", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
} as const;

function Recording({ entry: e, search }: { entry: CallRecordingEntry; search: string | null }) {
  const router = useRouter();
  const audio = useRef<HTMLAudioElement | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const names = e.participants.map((p) => (p.side === "client" ? `${p.name} (client)` : p.name)).join(", ");
  const status = STATUS[e.transcriptStatus];
  const retry = () =>
    start(async () => {
      setError(null);
      const r = await retryCallTranscriptAction(e.id);
      if (!r.ok) setError(r.error);
      router.refresh();
    });
  return (
    <li>
      <Card className="space-y-3 p-3 sm:p-4" data-call-recording-entry={e.id} data-transcript={e.transcriptStatus}>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink">
              {WHEN.format(new Date(e.startedAt))}
              {e.status !== "recording" ? <span className="font-normal text-muted"> · {formatCallDuration(e.durationMs)}</span> : null}
            </p>
            <p className="text-sm break-words text-muted">{names || "Client call"}</p>
          </div>
          <Badge tone={status.tone}>{status.label}</Badge>
        </div>
        {e.status === "ready" ? <Player audio={audio} src={`/api/comm-calls/recordings/${e.id}/audio`} label={`Recording of ${WHEN.format(new Date(e.startedAt))}`} /> : null}
        {e.transcriptStatus === "failed" ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <p className="min-w-0 flex-1 text-danger">{e.transcriptError ?? "The transcript didn't work."}</p>
            <Button type="button" size="sm" variant="secondary" onClick={retry} disabled={pending}>
              <RotateCw className={cn("size-3.5", pending && "animate-spin")} /> Retry
            </Button>
          </div>
        ) : null}
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        {e.transcriptStatus === "ready" ? (
          <div>
            {!open && e.snippet ? <p className="line-clamp-2 text-sm text-muted">{e.snippet}</p> : null}
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="mt-1 inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline">
              <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} /> {open ? "Hide transcript" : "Show transcript"}
            </button>
            {open ? (
              <Transcript
                id={e.id}
                search={search}
                onCue={(at) => {
                  if (!audio.current) return;
                  audio.current.currentTime = at;
                  void audio.current.play().catch(() => undefined);
                }}
              />
            ) : null}
          </div>
        ) : null}
      </Card>
    </li>
  );
}

/** Browsers' own recordings don't say how long they are: looking for the end once makes the player find out. */
function Player({ audio, src, label }: { audio: { current: HTMLAudioElement | null }; src: string; label: string }) {
  return (
    <audio
      ref={(el) => {
        audio.current = el;
      }}
      src={src}
      controls
      preload="none"
      aria-label={label}
      className="h-10 w-full"
      onLoadedMetadata={(ev) => {
        const el = ev.currentTarget;
        if (Number.isFinite(el.duration)) return;
        const back = el.currentTime;
        const found = () => {
          if (!Number.isFinite(el.duration)) return;
          el.removeEventListener("durationchange", found);
          el.currentTime = back;
        };
        el.addEventListener("durationchange", found);
        el.currentTime = 1e9;
      }}
    />
  );
}

function marked(text: string, find: string): ReactNode {
  const q = find.trim().toLowerCase();
  if (!q) return text;
  const out: ReactNode[] = [];
  const low = text.toLowerCase();
  let at = 0;
  for (let i = low.indexOf(q); i >= 0; i = low.indexOf(q, at)) {
    out.push(text.slice(at, i), <mark key={i} className="rounded bg-warning/30 text-ink">{text.slice(i, i + q.length)}</mark>);
    at = i + q.length;
  }
  out.push(text.slice(at));
  return out;
}

function Transcript({ id, search, onCue }: { id: string; search: string | null; onCue: (seconds: number) => void }) {
  const [data, setData] = useState<CallTranscript | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [find, setFind] = useState(search ?? "");
  useEffect(() => {
    let on = true;
    void callTranscriptAction(id).then((r) => {
      if (!on) return;
      if (!r.ok) setError(r.error);
      else if (!r.data) setError("The transcript isn't there any more.");
      else setData(r.data);
    });
    return () => {
      on = false;
    };
  }, [id]);
  if (error) return <p role="alert" className="mt-2 text-sm text-danger">{error}</p>;
  if (!data) return <p className="mt-2 text-sm text-muted">Loading…</p>;
  if (!data.text) return <p className="mt-2 text-sm text-muted">No speech was heard on this recording.</p>;
  const q = find.trim().toLowerCase();
  const lines = q ? data.segments.filter((s) => s.text.toLowerCase().includes(q)) : data.segments;
  return (
    <div className="mt-2 space-y-2" data-call-transcript>
      <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find in this transcript" aria-label="Find in this transcript" className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink placeholder:text-subtle focus:border-brand focus:outline-none" />
      {data.segments.length ? (
        <ol className="max-h-96 space-y-2 overflow-y-auto text-sm">
          {lines.map((s, i) => (
            <li key={i} className="flex gap-3">
              <button type="button" onClick={() => onCue(s.start)} aria-label={`Play from ${formatCue(s.start)}`} className="shrink-0 font-mono text-xs leading-5 text-brand hover:underline">{formatCue(s.start)}</button>
              <p className="min-w-0 break-words text-ink">
                {s.speaker ? <span className="mr-1.5 font-semibold">{s.speaker}</span> : null}
                {marked(s.text, find)}
              </p>
            </li>
          ))}
          {!lines.length ? <li className="text-muted">Not in this transcript.</li> : null}
        </ol>
      ) : (
        <p className="max-h-96 overflow-y-auto text-sm break-words whitespace-pre-wrap text-ink">{marked(data.text, find)}</p>
      )}
    </div>
  );
}
