"use client";

import {
  COMM_TICKET_PRIORITIES,
  COMM_TICKET_STATUSES,
  googleCalendarAddLink,
  meetingWhen,
  TICKET_PRIORITY_LABEL,
  TICKET_STATUS_LABEL,
  ticketLabel,
  zoneLabel,
  type CommMeetingCard,
  type CommTicketCard,
  type CommTicketPriority,
  type CommTicketStatus,
} from "@asr/core/comm-cards-client";
import type { CommMessage, CommPerson } from "@asr/core/comm-hub-client";
import { CalendarDays, CalendarPlus, Download, ExternalLink, Ticket, Video } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Badge, Button, Checkbox, cn, Input, Select, Textarea } from "@/components/ui";
import { Dialog, DropdownItem, DropdownMenu } from "@/components/ui/overlay";
import { hubNotetakerAction } from "@/components/meetings/actions";
import { commTicketProjectsAction, createCommMeetingAction, createCommTicketAction, setCommTicketStatusAction } from "./card-actions";
import { Formatted, CommExtensionsContext, useCommExtensions, useCommPane, type CommExtensions } from "./message-parts";

/**
 * Communication Hub Phase B (docs/COMM-HUB.md "Tickets" and "Meetings"), through the chat's extension slots: "Turn
 * into Ticket" in a client message's ⋯ menu, "Schedule Meeting" in the header, and the ticket and meeting cards under
 * their messages. Wraps a ChatPane; merges with any extensions around it.
 */
export function CommHubExtras({ children }: { children: ReactNode }) {
  const parent = useCommExtensions();
  const [ticketFor, setTicketFor] = useState<CommMessage | null>(null);
  const value = useMemo<CommExtensions>(
    () => ({
      ...parent,
      headerActions: (
        <>
          {parent.headerActions}
          <HeaderActions ticketFor={ticketFor} onTicketClose={() => setTicketFor(null)} />
        </>
      ),
      messageMenuItems: (m) => (
        <>
          {parent.messageMenuItems?.(m)}
          <TicketMenuItem m={m} onOpen={() => setTicketFor(m)} />
        </>
      ),
      messageFooter: (m) => (
        <>
          {parent.messageFooter?.(m)}
          <MessageCards m={m} />
        </>
      ),
    }),
    [parent, ticketFor],
  );
  return <CommExtensionsContext.Provider value={value}>{children}</CommExtensionsContext.Provider>;
}

/** The agency's team, in a chat it runs (not the client's view of it). */
function useOperator() {
  const pane = useCommPane();
  return pane && pane.conversation.isOperator && !pane.clientView ? pane : null;
}

function HeaderActions({ ticketFor, onTicketClose }: { ticketFor: CommMessage | null; onTicketClose: () => void }) {
  const pane = useOperator();
  const [scheduling, setScheduling] = useState(false);
  if (!pane) return null;
  return (
    <>
      {pane.conversation.canPost ? (
        <Button type="button" variant="secondary" size="sm" onClick={() => setScheduling(true)} aria-label="Schedule Meeting" title="Schedule Meeting">
          <CalendarPlus /> <span className="hidden sm:inline">Schedule Meeting</span>
        </Button>
      ) : null}
      {scheduling ? <MeetingDialog onClose={() => setScheduling(false)} /> : null}
      {ticketFor ? <TicketDialog m={ticketFor} onClose={onTicketClose} /> : null}
    </>
  );
}

function TicketMenuItem({ m, onOpen }: { m: CommMessage; onOpen: () => void }) {
  const pane = useOperator();
  if (!pane || pane.conversation.kind !== "client" || m.kind !== "user" || m.deleted) return null;
  return (
    <DropdownItem onSelect={onOpen}>
      <Ticket /> Turn into Ticket
    </DropdownItem>
  );
}

const firstLine = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 80);

function TicketDialog({ m, onClose }: { m: CommMessage; onClose: () => void }) {
  const pane = useCommPane()!;
  const conv = pane.conversation;
  // On an internal workspace: those on its team who are on the agency's team too (a ticket goes on their My board).
  const team = conv.people.filter((p) => (conv.internal ? p.team : p.side === "agency") && p.current);
  const [projects, setProjects] = useState<{ id: string; name: string }[] | null>(null);
  const [title, setTitle] = useState(firstLine(m.body) || (m.files[0]?.name ?? ""));
  const [projectId, setProjectId] = useState("");
  const [priority, setPriority] = useState<CommTicketPriority>("medium");
  const [assigneeId, setAssigneeId] = useState(team.some((p) => p.id === pane.me) ? pane.me : "");
  const [showToClient, setShowToClient] = useState(true);
  const [includeContext, setIncludeContext] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!conv.subAccountId) return;
    let live = true;
    void commTicketProjectsAction(conv.subAccountId).then((r) => {
      if (!live) return;
      const list = r.ok ? r.data : [];
      setProjects(list);
      if (list[0]) setProjectId(list[0].id);
    });
    return () => {
      live = false;
    };
  }, [conv.subAccountId]);

  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())} title="Turn into Ticket" description="The ticket goes on the assignee's My board (and the project, if you pick one), linked to this message." wide>
      <form
        className="space-y-4"
        data-testid="comm-ticket-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          const r = await createCommTicketAction({ messageId: m.id, title, priority, projectId: projectId || null, assigneeId: assigneeId || null, showToClient, includeContext });
          setBusy(false);
          if (!r.ok) return setError(r.error);
          // The card shows under the message at once; the refresh only catches up the rest.
          pane.putCards({ tickets: [r.data] });
          onClose();
          toast.success(`${ticketLabel(r.data.number)} created and linked to the message.`);
          void pane.refresh();
        }}
      >
        <blockquote className="max-h-32 overflow-y-auto rounded-lg border-l-4 border-brand/40 bg-surface-muted px-3 py-2 text-sm break-words whitespace-pre-wrap text-ink">
          <span className="mb-1 block text-xs font-medium text-muted">{m.authorName}</span>
          {m.body ? <Formatted body={m.body} format={m.format} /> : (m.files.length ? m.files.map((f) => f.name).join(", ") : "")}
        </blockquote>
        <label className="block text-sm font-medium text-ink">
          Ticket title
          <Input className="mt-1" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required autoFocus />
        </label>
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="block text-sm font-medium text-ink">
            Project
            <Select className="mt-1" value={projectId} onChange={(e) => setProjectId(e.target.value)} disabled={!projects}>
              {projects === null ? <option value="">Loading…</option> : null}
              {projects?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              {projects ? <option value="">No project (My board only)</option> : null}
            </Select>
          </label>
          <label className="block text-sm font-medium text-ink">
            Priority
            <Select className="mt-1" value={priority} onChange={(e) => setPriority(e.target.value as CommTicketPriority)}>
              {COMM_TICKET_PRIORITIES.map((p) => <option key={p} value={p}>{TICKET_PRIORITY_LABEL[p]}</option>)}
            </Select>
          </label>
          <label className="block text-sm font-medium text-ink">
            Assign to
            <Select className="mt-1" value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
              <option value="">Nobody yet</option>
              {team.map((p) => <option key={p.id} value={p.id}>{p.name}{p.id === pane.me ? " (you)" : ""}</option>)}
            </Select>
          </label>
        </div>
        <div className="space-y-2">
          <Checkbox label={conv.internal ? "Post the ticket status on the message so everyone in the chat can follow it" : "Post the ticket status on the message so the client can follow it"} checked={showToClient} onChange={(e) => setShowToClient(e.target.checked)} />
          <Checkbox label="Attach the message's files and thread" checked={includeContext} onChange={(e) => setIncludeContext(e.target.checked)} />
        </div>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !title.trim()}>{busy ? "Creating…" : "Create Ticket & Link to Chat"}</Button>
        </div>
      </form>
    </Dialog>
  );
}

const ymd = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const DURATIONS = [15, 30, 45, 60, 90, 120];

function GuestList({ label, people, picked, onChange, me }: { label: string; people: CommPerson[]; picked: Set<string>; onChange: (next: Set<string>) => void; me: string }) {
  if (!people.length) return null;
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 text-sm font-medium text-ink">{label}</legend>
      <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-line p-2">
        {people.map((p) => (
          <Checkbox
            key={p.id}
            className="flex w-full min-w-0"
            label={<span className="min-w-0 truncate">{p.name}{p.id === me ? " (you)" : ""}</span>}
            checked={picked.has(p.id)}
            onChange={(e) => {
              const next = new Set(picked);
              if (e.target.checked) next.add(p.id);
              else next.delete(p.id);
              onChange(next);
            }}
          />
        ))}
      </div>
    </fieldset>
  );
}

function MeetingDialog({ onClose }: { onClose: () => void }) {
  const pane = useCommPane()!;
  const conv = pane.conversation;
  // The account's clock, like every time in the chat (not the device's: a team member abroad books in the client's time).
  const zone = conv.timeZone;
  const agency = conv.people.filter((p) => p.side === (conv.internal ? "account" : "agency") && p.current);
  const client = conv.kind === "client" ? conv.people.filter((p) => p.side === "client" && p.current) : [];
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(() => ymd(new Date(Date.now() + 86_400_000), zone));
  const [time, setTime] = useState("11:00");
  const [minutes, setMinutes] = useState(30);
  const [agencyGuests, setAgencyGuests] = useState(() => new Set(agency.some((p) => p.id === pane.me) ? [pane.me] : []));
  const [clientGuests, setClientGuests] = useState(() => new Set(client.map((p) => p.id)));
  const [wantMeet, setWantMeet] = useState(true);
  // The notetaker (docs/NOTETAKER.md): offered where the agency has it, on by itself when the client is invited.
  const [canRecord, setCanRecord] = useState(false);
  const [record, setRecord] = useState<boolean | null>(null);
  const account = conv.kind === "client" ? conv.subAccountId : null;
  useEffect(() => {
    let here = true;
    if (account) void hubNotetakerAction(account).then((r) => here && r.ok && setCanRecord(r.data), () => undefined);
    return () => void (here = false);
  }, [account]);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const guests = agencyGuests.size + clientGuests.size;

  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())} title="Schedule Meeting" description={`Posted in this topic with a card everyone can join from. Times are in ${zone} (${zoneLabel(zone)}).`} wide>
      <form
        className="space-y-4"
        data-testid="comm-meeting-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          const r = await createCommMeetingAction({ topicId: pane.topicId, title, date, time, minutes, timeZone: zone, agencyGuests: [...agencyGuests], clientGuests: [...clientGuests], wantMeet, notetaker: record ?? undefined, notes });
          setBusy(false);
          if (!r.ok) return setError(r.error);
          pane.putCards({ meetings: [r.data] });
          onClose();
          // The invites go out in the background; the card says "Sending invites…" until they have.
          toast.success("Meeting posted. Sending the invites…");
          await pane.refresh();
        }}
      >
        <label className="block text-sm font-medium text-ink">
          Meeting title
          <Input className="mt-1" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required autoFocus placeholder="Monthly review" />
        </label>
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="block text-sm font-medium text-ink">
            Date
            <Input className="mt-1" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          </label>
          <label className="block text-sm font-medium text-ink">
            Start time
            <Input className="mt-1" type="time" value={time} onChange={(e) => setTime(e.target.value)} required />
          </label>
          <label className="block text-sm font-medium text-ink">
            Duration
            <Select className="mt-1" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
              {DURATIONS.map((d) => <option key={d} value={d}>{d < 60 ? `${d} min` : `${d / 60} h`.replace(".5 h", " h 30 min")}</option>)}
            </Select>
          </label>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <GuestList label={conv.internal ? "Guests" : "Agency team"} people={agency} picked={agencyGuests} onChange={setAgencyGuests} me={pane.me} />
          {conv.internal ? null : <GuestList label="Client team" people={client} picked={clientGuests} onChange={setClientGuests} me={pane.me} />}
        </div>
        <Checkbox label="Auto-generate Google Meet link" checked={wantMeet} onChange={(e) => setWantMeet(e.target.checked)} />
        {canRecord && wantMeet ? (
          <div>
            <Checkbox label="Record with the notetaker" checked={record ?? clientGuests.size > 0} onChange={(e) => setRecord(e.target.checked)} />
            <p className="mt-1 pl-6 text-xs text-muted">It asks to join the call, and everyone sees it there. The recording and its notes go under Meetings, for your team only. Tell people they&apos;re being recorded.</p>
          </div>
        ) : null}
        <label className="block text-sm font-medium text-ink">
          Notes <span className="font-normal text-muted">(optional)</span>
          <Textarea className="mt-1" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} rows={3} placeholder="Agenda, links…" />
        </label>
        <p className="text-xs text-muted">
          Invites go from your connected calendar (Google emails every guest). Without one, the meeting is still posted with an .ics file and Add to calendar.
        </p>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !title.trim() || !guests}>{busy ? "Posting…" : "Send Invites & Post in Chat"}</Button>
        </div>
      </form>
    </Dialog>
  );
}

// ── Cards under messages ──────────────────────────────────────────────────────────────────────────────────────

const STATUS_TONE = { open: "neutral", in_progress: "brand", done: "success" } as const;
const PRIORITY_TONE = { low: "neutral", medium: "neutral", high: "warning", urgent: "danger" } as const;

function MessageCards({ m }: { m: CommMessage }) {
  const pane = useCommPane();
  if (!pane || m.deleted) return null;
  const tickets = pane.cards.tickets.filter((t) => t.messageId === m.id);
  const meetings = pane.cards.meetings.filter((x) => x.messageId === m.id);
  if (!tickets.length && !meetings.length) return null;
  return (
    <div className="mt-1.5 flex min-w-0 flex-col gap-1.5">
      {tickets.map((t) => <TicketPill key={t.id} t={t} />)}
      {meetings.map((x) => <MeetingCard key={x.id} m={x} />)}
    </div>
  );
}

function TicketPill({ t }: { t: CommTicketCard }) {
  const pane = useCommPane()!;
  // The picked status shows at once; it settles on the saved card, or goes back if the save is refused.
  const [saving, setSaving] = useState<CommTicketStatus | null>(null);
  const operator = pane.conversation.isOperator && !pane.clientView;
  const assignee = t.assigneeId ? pane.conversation.people.find((p) => p.id === t.assigneeId)?.name : null;
  return (
    <div className="flex max-w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 self-start rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs" data-testid="comm-ticket-card">
      <Ticket className="size-3.5 shrink-0 text-brand" />
      <span className="shrink-0 font-mono font-semibold text-ink">{ticketLabel(t.number)}</span>
      <span className="min-w-0 break-words text-ink">{t.title}</span>
      {operator ? (
        <select
          aria-label={`Status of ${ticketLabel(t.number)}`}
          value={saving ?? t.status}
          aria-busy={saving ? true : undefined}
          onChange={async (e) => {
            const next = e.target.value as CommTicketStatus;
            const before = t.status;
            setSaving(next);
            pane.putCards({ tickets: [{ ...t, status: next }] });
            const r = await setCommTicketStatusAction(t.id, next);
            setSaving(null);
            if (!r.ok) {
              pane.putCards({ tickets: [{ ...t, status: before }] });
              toast.error(r.error);
              return;
            }
            if (r.data) pane.putCards({ tickets: [r.data] });
            toast.success(`${ticketLabel(t.number)} is ${TICKET_STATUS_LABEL[next].toLowerCase()}.`);
          }}
          className={cn("rounded-md border border-line bg-surface px-1.5 py-0.5 text-xs text-ink", saving && "opacity-70")}
        >
          {COMM_TICKET_STATUSES.map((s) => <option key={s} value={s}>{TICKET_STATUS_LABEL[s]}</option>)}
        </select>
      ) : (
        <Badge tone={STATUS_TONE[t.status]}>{TICKET_STATUS_LABEL[t.status]}</Badge>
      )}
      <Badge tone={PRIORITY_TONE[t.priority]}>{TICKET_PRIORITY_LABEL[t.priority]}</Badge>
      {operator && assignee ? <span className="text-muted">· {assignee}</span> : null}
      {operator && !t.showToClient ? <span className="text-subtle">· team only</span> : null}
    </div>
  );
}

function MeetingCard({ m }: { m: CommMeetingCard }) {
  const pane = useCommPane()!;
  const operator = pane.conversation.isOperator && !pane.clientView;
  const names = [...m.agencyGuestIds, ...m.clientGuestIds].map((id) => pane.conversation.people.find((p) => p.id === id)?.name).filter((n): n is string => !!n);
  const count = m.agencyGuestIds.length + m.clientGuestIds.length;
  const over = Date.parse(m.endsAt) < Date.now();
  return (
    <div className="w-full max-w-md min-w-0 rounded-xl border border-line bg-surface p-3 shadow-xs" data-testid="comm-meeting-card">
      <div className="flex min-w-0 items-start gap-2.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand"><CalendarDays className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold break-words text-ink">{m.title}</p>
          <p className="text-xs break-words text-muted" suppressHydrationWarning>{meetingWhen({ ...m, timeZone: pane.conversation.timeZone })}</p>
          <p className="mt-0.5 text-xs break-words text-muted" title={names.join(", ")}>
            {count} {count === 1 ? "guest" : "guests"}{names.length ? `: ${names.slice(0, 4).join(", ")}${names.length > 4 ? ` and ${names.length - 4} more` : ""}` : ""}
          </p>
        </div>
      </div>
      {m.notes ? <p className="mt-2 text-xs break-words whitespace-pre-wrap text-ink">{m.notes}</p> : null}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        {m.meetUrl ? (
          <a href={m.meetUrl} target="_blank" rel="noopener noreferrer" className={cn("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium", over ? "border border-line text-ink hover:bg-surface-muted" : "bg-action text-on-action hover:bg-action-hover")}>
            <Video className="size-4" /> Join
          </a>
        ) : null}
        <DropdownMenu trigger={<button type="button" className="inline-flex items-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-sm font-medium text-ink hover:bg-surface-muted"><CalendarPlus className="size-4" /> Add to calendar</button>}>
          <DropdownItem asChild>
            <a href={googleCalendarAddLink(m)} target="_blank" rel="noopener noreferrer"><ExternalLink /> Google Calendar</a>
          </DropdownItem>
          <DropdownItem asChild>
            <a href={`/api/comm-hub/meetings/${m.id}/ics`} download><Download /> Download .ics (Outlook, Apple)</a>
          </DropdownItem>
        </DropdownMenu>
      </div>
      {operator && m.inviteStatus !== "sent" ? (
        <p className="mt-2 text-xs text-muted">
          {m.inviteStatus === "pending" ? "Sending invites…" : m.inviteStatus === "no_calendar" ? "No invites emailed: connect your calendar to send them and make Meet links." : "Calendar invites couldn't be sent."}
        </p>
      ) : null}
    </div>
  );
}
