"use client";

import { formatCallDuration, formatCue } from "@asr/core/comm-calls-client";
import {
  MEETING_KIND_LABELS, meetingBadge, meetingError, meetingLive, meetingMoving, offNotice, setupNotice,
  type MeetingEntry, type MeetingTranscript, type NotetakerSetup,
} from "@asr/core/meetings-client";
import { CalendarClock, Info, Loader2, MoreHorizontal, Pencil, RotateCw, Search, Square, Trash2, Video, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { Badge, Button, Card, cn, EmptyState, Input, Label, Select } from "@/components/ui";
import { Dialog, DropdownItem, DropdownMenu } from "@/components/ui/overlay";
import { fromLocalInput, SHORT_TIME, toLocalInput, zoneTime } from "@/lib/zone-time";
import { deleteMeetingAction, meetingsAction, meetingTranscriptAction, recordHubMeetingAction, recordMeetingAction, retryMeetingAction, setNotetakerNameAction, stopMeetingAction } from "./actions";
import { RecordingRow } from "./recording-row";

/**
 * Recorded Google Meet calls (docs/NOTETAKER.md): a contact's Call Recordings tab and the Client Hub's Meetings tab. Each
 * one is a row that opens to its player, what was said and by whom, a summary, action items and decisions. Rows come from RLS.
 */

const LOOK_AGAIN_MS = 10_000;
const TONES = { plain: "neutral", live: "danger", busy: "brand", good: "success", bad: "warning" } as const;
type Upcoming = { id: string; title: string; url: string; startsAt: string };
type HubKind = "client" | "internal";

export function MeetingsPanel({ agencyId, subAccountId, contactId = null, timeZone, initial, setup: firstSetup, upcoming = [], canManage }: {
  agencyId: string;
  subAccountId: string;
  /** A contact's own recordings; without it, the Client Hub's (client and internal ones). */
  contactId?: string | null;
  timeZone: string;
  initial: MeetingEntry[];
  setup: NotetakerSetup | null;
  upcoming?: Upcoming[];
  canManage: boolean;
}) {
  const [entries, setEntries] = useState(initial);
  const [setup, setSetup] = useState(firstSetup);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<HubKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState<string[]>([]);
  const turn = useRef(0);

  const load = useCallback(async (q: string, k: HubKind | null) => {
    const mine = ++turn.current;
    const r = await meetingsAction({ subAccountId, contactId, kind: k, search: q }).catch(() => ({ error: "Couldn't load the meetings. Check your connection." }) as const);
    if (mine !== turn.current) return;
    if (!("data" in r)) return setError(r.error);
    setError(null);
    setEntries(r.data.entries);
    setSetup(r.data.setup);
  }, [subAccountId, contactId]);
  const reload = useCallback(() => load(search, kind), [load, search, kind]);

  // Typing waits a moment before it asks; the first list came with the page.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false);
    const t = setTimeout(() => void load(search, kind), 300);
    return () => clearTimeout(t);
  }, [search, kind, load]);

  const moving = entries.some((e) => meetingMoving(e));
  useEffect(() => {
    if (!moving) return;
    const t = setInterval(() => document.visibilityState === "visible" && void reload(), LOOK_AGAIN_MS);
    return () => clearInterval(t);
  }, [moving, reload]);

  const works = !!setup && (setup.enabled || (!contactId && setup.hub));
  // Turned off comes first: what else is missing only matters where it can be used.
  const off = setup && offNotice(setup, !contactId);
  const notice = off ?? (setup && setupNotice(setup));
  const suggestions = setup?.hub ? upcoming.filter((u) => !asked.includes(u.id)) : [];
  const filtered = !!search.trim() || !!kind;
  return (
    <div className="space-y-3" data-meetings-panel>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-40 flex-1">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-subtle" aria-hidden />
          <Input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search titles, people and transcripts" aria-label="Search meetings" className="pl-8" />
        </div>
        {contactId ? null : (
          <Select value={kind ?? ""} onChange={(e) => setKind((e.target.value || null) as HubKind | null)} aria-label="Type of meeting" className="w-auto">
            <option value="">All meetings</option>
            <option value="client">Client</option>
            <option value="internal">Internal</option>
          </Select>
        )}
        {canManage && setup?.enabled ? <RecordDialog subAccountId={subAccountId} contactId={contactId} timeZone={timeZone} setup={setup} onDone={reload} /> : null}
      </div>
      {notice ? (
        <Card className="flex items-start gap-3 p-3 sm:p-4" data-notetaker-setup={off ? "off" : setup!.worker}>
          <Info className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <div className="min-w-0 text-sm">
            <p className="font-medium text-ink">{notice.title}</p>
            <p className="text-muted">{notice.body}</p>
          </div>
        </Card>
      ) : null}
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      {canManage && suggestions.length && !filtered ? (
        <Card className="p-3 sm:p-4">
          <p className="text-sm font-medium text-ink">Coming up with this client</p>
          <ul className="mt-2 space-y-2">
            {suggestions.map((u) => (
              <Suggestion key={u.id} u={u} timeZone={timeZone} onDone={() => {
                setAsked((a) => [...a, u.id]);
                void reload();
              }} />
            ))}
          </ul>
        </Card>
      ) : null}
      {entries.length ? (
        entries.map((e) => <MeetingCard key={e.id} entry={e} timeZone={timeZone} canManage={canManage} showKind={!contactId} find={search} onChange={reload} />)
      ) : (
        <EmptyState icon={Video} title={filtered ? "No meetings match" : "No recorded meetings yet"}>
          {filtered ? "Try other words, or show all meetings." : !works ? "Recordings show here once the notetaker is on." : !setup?.enabled ? "Schedule a meeting with this client in the chat, and the notetaker joins, records and writes up the call." : contactId
            ? "Turn on Auto-record meetings in a calendar's settings, or paste a Google Meet link with Record a meeting."
            : "Paste a Google Meet link with Record a meeting. The notetaker joins, records and writes up the call."}
        </EmptyState>
      )}
      {setup && works && !contactId ? <NotetakerName key={setup.name} agencyId={agencyId} setup={setup} onDone={reload} /> : null}
    </div>
  );
}

function Suggestion({ u, timeZone, onDone }: { u: Upcoming; timeZone: string; onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <li className="flex flex-wrap items-center gap-2 text-sm">
      <CalendarClock className="size-4 shrink-0 text-muted" aria-hidden />
      <p className="min-w-0 flex-1 break-words text-ink">{u.title} <span className="text-muted">· {zoneTime(u.startsAt, timeZone, SHORT_TIME)}</span></p>
      <Button size="sm" variant="secondary" disabled={pending} onClick={() => start(async () => {
        const r = await recordHubMeetingAction(u.id);
        if (r.ok) onDone();
        else setError(r.error);
      })}>Record</Button>
      {error ? <p role="alert" className="w-full text-danger">{error}</p> : null}
    </li>
  );
}

function RecordDialog({ subAccountId, contactId, timeZone, setup, onDone }: { subAccountId: string; contactId: string | null; timeZone: string; setup: NotetakerSetup; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [when, setWhen] = useState<"now" | "later">("now");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const submit = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    const f = new FormData(ev.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "");
    const at = when === "later" ? fromLocalInput(text("startsAt"), timeZone) : "";
    if (when === "later" && !at) return setError("Pick the meeting's date and time.");
    setError(null);
    start(async () => {
      const r = await recordMeetingAction(subAccountId, {
        kind: contactId ? "contact" : text("kind") === "internal" ? "internal" : "client",
        contactId,
        url: text("url"),
        title: text("title"),
        startsAt: at || null,
        minutes: Number(text("minutes")) || 60,
      });
      if (!r.ok) return setError(r.error);
      setOpen(false);
      onDone();
    });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setError(null);
        setWhen("now");
      }}
      trigger={<Button><Video className="size-4" /> Record a meeting</Button>}
      title="Record a meeting"
      description={`"${setup.name}" asks to join the call. Someone in the meeting has to let it in, and everyone sees it there.`}
    >
      <form onSubmit={submit} className="space-y-4">
        <div>
          <Label htmlFor="meeting-url">Google Meet link</Label>
          <Input id="meeting-url" name="url" required autoFocus placeholder="https://meet.google.com/abc-defg-hij" inputMode="url" autoComplete="off" />
        </div>
        <div>
          <Label htmlFor="meeting-title" hint="optional">Title</Label>
          <Input id="meeting-title" name="title" maxLength={200} placeholder={contactId ? "Discovery call" : "Weekly review"} />
        </div>
        {contactId ? null : (
          <div>
            <Label htmlFor="meeting-kind">Type</Label>
            <Select id="meeting-kind" name="kind" defaultValue="client">
              <option value="client">Client meeting</option>
              <option value="internal">Internal meeting</option>
            </Select>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="meeting-when">When</Label>
            <Select id="meeting-when" value={when} onChange={(e) => setWhen(e.target.value as "now" | "later")}>
              <option value="now">Join now</option>
              <option value="later">At a set time</option>
            </Select>
          </div>
          <div>
            <Label htmlFor="meeting-minutes">Planned length</Label>
            <Select id="meeting-minutes" name="minutes" defaultValue="60">
              {[15, 30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} minutes</option>)}
            </Select>
          </div>
        </div>
        {when === "later" ? (
          <div>
            <Label htmlFor="meeting-start" hint={timeZone}>Starts</Label>
            <Input id="meeting-start" name="startsAt" type="datetime-local" required defaultValue={toLocalInput(new Date(Date.now() + 3600_000).toISOString(), timeZone)} />
          </div>
        ) : null}
        <p className="text-xs text-muted">Tell people they&apos;re being recorded. In many places the law asks for it.</p>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
          <Button type="submit" disabled={pending}>{pending ? <Loader2 className="size-4 animate-spin" /> : null} {when === "now" ? "Send the notetaker" : "Schedule"}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** The name people see in the meeting, for the whole agency. */
function NotetakerName({ agencyId, setup, onDone }: { agencyId: string; setup: NotetakerSetup; onDone: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(setup.name);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (!setup.canRename) return null;
  if (!editing) {
    return (
      <p className="flex flex-wrap items-center gap-1 text-xs text-muted">
        In meetings it&apos;s called <span className="font-medium text-ink">{setup.name}</span>
        <button type="button" onClick={() => setEditing(true)} className="inline-flex items-center gap-1 font-medium text-brand hover:underline"><Pencil className="size-3" aria-hidden /> Rename</button>
      </p>
    );
  }
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await setNotetakerNameAction(agencyId, name);
          if (!r.ok) return setError(r.error);
          setEditing(false);
          onDone();
        });
      }}
    >
      <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} aria-label="Notetaker's name" className="w-64" />
      <Button type="submit" size="sm" disabled={pending}>Save</Button>
      <Button size="sm" variant="secondary" onClick={() => setEditing(false)}>Cancel</Button>
      <p className="w-full text-xs text-muted">For all of your agency&apos;s meetings. Leave it empty for the usual name.</p>
      {error ? <p role="alert" className="w-full text-sm text-danger">{error}</p> : null}
    </form>
  );
}

const CANCELED = { appointment: "The booking was canceled or moved away from this link.", manual: "Canceled by your team.", calendar_off: "Auto-record was turned off for this calendar.", access_off: "The notetaker was turned off for this account." } as const;

/** Why there's nothing to play or read yet, or ever, as the opened row says it. */
function waitingNote(e: MeetingEntry): string | null {
  switch (e.status) {
    case "scheduled": return "The notetaker asks to join when the meeting starts.";
    case "joining": return "Asking to join. Someone in the meeting may have to press Admit.";
    case "recording": return e.stopping ? "Leaving the meeting. The recording shows here in a moment." : "The notetaker is in the meeting. The recording shows here once it ends.";
    case "failed": return meetingError(e.error);
    case "canceled": return e.cancelReason ? CANCELED[e.cancelReason] : null;
    case "ready": return e.transcriptStatus === "pending" || e.transcriptStatus === "processing" ? "The transcript is being written. You can listen to the recording already." : null;
  }
}

function MeetingCard({ entry: e, timeZone, canManage, showKind, find, onChange }: { entry: MeetingEntry; timeZone: string; canManage: boolean; showKind: boolean; find: string; onChange: () => void }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const badge = meetingBadge(e);
  const act = (fn: (id: string) => Promise<{ ok?: boolean; error?: string }>) =>
    start(async () => {
      setError(null);
      const r = await fn(e.id);
      if (!r.ok) setError(r.error ?? "That didn't work.");
      onChange();
    });
  const live = meetingLive(e);
  const failed = e.status === "ready" ? (e.transcriptStatus === "failed" ? (e.transcriptError ?? "The transcript didn't work.") : e.summaryStatus === "failed" ? `Summary: ${e.summaryError ?? "it didn't work."}` : null) : null;
  const why = waitingNote(e);
  const meta = [
    showKind ? MEETING_KIND_LABELS[e.kind] : null,
    zoneTime(e.startsAt, timeZone),
    e.status === "ready" && e.durationMs ? formatCallDuration(e.durationMs) : null,
  ].filter(Boolean).join(" · ");
  return (
    <Card data-meeting={e.id} data-status={e.status} data-transcript={e.transcriptStatus} data-summary={e.summaryStatus}>
      <RecordingRow
        title={e.title}
        meta={meta}
        className="p-3 sm:px-4"
        badge={
          <Badge tone={TONES[badge.tone]}>
            {badge.tone === "live" ? <span className="size-1.5 animate-pulse rounded-full bg-danger" aria-hidden /> : null}
            {badge.label}
          </Badge>
        }
        menu={canManage && !live ? (
          <DropdownMenu trigger={<button type="button" aria-label={`More for ${e.title}`} className="rounded-lg p-2 text-muted hover:bg-surface-muted hover:text-ink"><MoreHorizontal className="size-4" /></button>}>
            <DropdownItem onSelect={() => setSure(true)}><Trash2 /> Delete</DropdownItem>
          </DropdownMenu>
        ) : null}
        notice={sure || error ? (
          <div className="space-y-2 px-3 pb-3 sm:px-4">
            {sure ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-muted p-2.5 text-sm">
                <p className="min-w-0 flex-1 text-ink">Delete this meeting{e.status === "ready" ? ", its recording and transcript" : ""}? This can&apos;t be undone.</p>
                <Button size="sm" variant="secondary" onClick={() => setSure(false)}>Keep it</Button>
                <Button size="sm" variant="danger" disabled={pending} onClick={() => act(deleteMeetingAction)}>Delete</Button>
              </div>
            ) : null}
            {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
          </div>
        ) : null}
      >
        <div className="space-y-3 border-t border-line p-3 sm:p-4">
          {e.participants.length ? <p className="text-sm break-words text-ink" data-meeting-people><span className="text-muted">Participants:</span> {e.participants.join(", ")}</p> : null}
          {why ? <p className="text-sm text-muted">{why}</p> : null}
          {e.auto ? <p className="text-xs text-muted">From a booking on an Auto-record calendar.</p> : null}
          {canManage && (e.joinDetail || e.joinShot) ? (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium text-brand">What the notetaker saw</summary>
              {e.joinShot ? (
                <a href={`/api/meetings/${e.id}/join-shot`} target="_blank" rel="noreferrer" className="mt-2 inline-block font-medium text-brand hover:underline">Open the picture</a>
              ) : null}
              {e.joinDetail ? <p className="mt-2 max-h-48 overflow-y-auto rounded-lg bg-surface-muted p-2.5 text-xs break-words whitespace-pre-wrap text-muted">{e.joinDetail}</p> : null}
            </details>
          ) : null}
          {e.status === "scheduled" || live ? (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <a href={e.meetUrl} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">Open the meeting</a>
              {canManage && !e.stopping ? (
                <Button size="sm" variant="secondary" disabled={pending} onClick={() => act(stopMeetingAction)}>
                  {live ? <Square className="size-3.5" /> : <X className="size-3.5" />} {live ? "Stop recording" : "Don't record"}
                </Button>
              ) : null}
            </div>
          ) : null}
          {e.status === "ready" ? (
            <audio ref={audio} src={`/api/meetings/${e.id}/audio`} controls preload="none" aria-label={`Recording of ${e.title}`} className="h-10 w-full" />
          ) : null}
          {failed ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <p className="min-w-0 flex-1 text-danger">{failed}</p>
              {canManage ? <Button size="sm" variant="secondary" disabled={pending} onClick={() => act(retryMeetingAction)}><RotateCw className={cn("size-3.5", pending && "animate-spin")} /> Retry</Button> : null}
            </div>
          ) : null}
          {e.status === "ready" && e.transcriptStatus === "ready" ? (
            <Notes key={e.summaryStatus} entry={e} find={find} onCue={(at) => {
              if (!audio.current) return;
              audio.current.currentTime = at;
              void audio.current.play().catch(() => undefined);
            }} />
          ) : null}
        </div>
      </RecordingRow>
    </Card>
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

const SPEAKER_COLORS = ["text-brand", "text-success", "text-warning", "text-danger"];

function Notes({ entry, find: firstFind, onCue }: { entry: MeetingEntry; find: string; onCue: (seconds: number) => void }) {
  const [data, setData] = useState<MeetingTranscript | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [find, setFind] = useState(firstFind);
  // The list's own search carries over, also to a row opened before it.
  const [listFind, setListFind] = useState(firstFind);
  if (listFind !== firstFind) {
    setListFind(firstFind);
    setFind(firstFind);
  }
  useEffect(() => {
    let on = true;
    void meetingTranscriptAction(entry.id).then((r) => {
      if (!on) return;
      if (!r.ok) setError(r.error);
      else if (!r.data) setError("The transcript isn't there any more.");
      else setData(r.data);
    }, () => on && setError("Couldn't load the transcript. Check your connection."));
    return () => {
      on = false;
    };
  }, [entry.id]);
  if (error) return <p role="alert" className="mt-2 text-sm text-danger">{error}</p>;
  if (!data) return <p className="mt-2 text-sm text-muted">Loading…</p>;
  if (!data.text) return <p className="mt-2 text-sm text-muted">No speech was heard in this recording.</p>;
  const q = find.trim().toLowerCase();
  const lines = q ? data.segments.filter((s) => s.text.toLowerCase().includes(q) || s.speaker?.toLowerCase().includes(q)) : data.segments;
  const speakers = [...new Set(data.segments.flatMap((s) => (s.speaker ? [s.speaker] : [])))];
  return (
    <div className="mt-3 space-y-4" data-meeting-notes>
      {data.summary ? (
        <Section title="Summary"><p className="text-sm break-words whitespace-pre-wrap text-ink">{data.summary}</p></Section>
      ) : entry.summaryStatus === "pending" || entry.summaryStatus === "processing" ? (
        <p className="text-sm text-muted">Writing the summary…</p>
      ) : null}
      {data.actionItems.length ? (
        <Section title="Action items">
          <ul className="list-disc space-y-1 pl-5 text-sm text-ink">
            {data.actionItems.map((a, i) => <li key={i} className="break-words">{a.text}{a.owner ? <span className="text-muted"> · {a.owner}</span> : null}</li>)}
          </ul>
        </Section>
      ) : null}
      {data.decisions.length ? (
        <Section title="Key decisions">
          <ul className="list-disc space-y-1 pl-5 text-sm text-ink">{data.decisions.map((d, i) => <li key={i} className="break-words">{d}</li>)}</ul>
        </Section>
      ) : null}
      <Section title="Transcript">
        <Input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find in this transcript" aria-label="Find in this transcript" className="mb-2" />
        {data.segments.length ? (
          <ol className="max-h-96 space-y-2 overflow-y-auto text-sm" data-meeting-transcript>
            {lines.map((s, i) => (
              <li key={i} className="flex gap-3">
                <button type="button" onClick={() => onCue(s.start)} aria-label={`Play from ${formatCue(s.start)}`} className="shrink-0 font-mono text-xs leading-5 text-brand hover:underline">{formatCue(s.start)}</button>
                <p className="min-w-0 break-words text-ink">
                  <span className={cn("mr-1.5 font-semibold", s.speaker ? SPEAKER_COLORS[speakers.indexOf(s.speaker) % SPEAKER_COLORS.length] : "text-muted")}>{s.speaker ?? "Unknown"}</span>
                  {marked(s.text, find)}
                </p>
              </li>
            ))}
            {!lines.length ? <li className="text-muted">Not in this transcript.</li> : null}
          </ol>
        ) : (
          <p className="max-h-96 overflow-y-auto text-sm break-words whitespace-pre-wrap text-ink">{marked(data.text, find)}</p>
        )}
      </Section>
    </div>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section>
    <h4 className="mb-1 text-xs font-medium tracking-wide text-muted uppercase">{title}</h4>
    {children}
  </section>
);
