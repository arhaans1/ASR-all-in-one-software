"use client";

import {
  CALL_MAX_PEOPLE,
  CALL_STATE_LABELS,
  CALLBACK_NOTE_MAX,
  formatCallDuration,
  formatCallHours,
  microphoneProblem,
  VOICE_NOTE_MAX_MS,
  type CallablePerson,
  type CallAvailability,
  type CallbackCard,
  type CallStatus,
  type Huddle,
} from "@asr/core/comm-calls-client";
import { formatInZone, fromZonedInput, zoneLabel, zonedInputValue } from "@asr/core/comm-cards-client";
import type { VoiceAgentCard } from "@asr/core/voice-agent-client";
import { isMyTeamKind, type CommCallEvent, type CommKind, type CommMessage, type CommPerson } from "@asr/core/comm-hub-client";
import { useMyTeamChannel } from "@/components/comm-hub/my-team-live";
import { recorderType } from "@/lib/recorder-type";
import { CalendarClock, Check, ChevronDown, Headphones, Mic, Phone, PhoneCall, RotateCcw, Send, Square, Video, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Avatar, Badge, Button, cn, Input, Label, Textarea } from "@/components/ui";
import { Dialog, DropdownItem, DropdownMenu } from "@/components/ui/overlay";
import { CommExtensionsContext, useCommExtensions, useCommPane, type CommExtensions } from "@/components/comm-hub/message-parts";
import { useCommChannel } from "@/components/comm-hub/use-comm-feed";
import {
  callAvailabilityAction,
  listCallbacksAction,
  requestCallbackAction,
  sendVoiceNoteAction,
  setCallStatusAction,
  startVoiceNoteAction,
  updateCallbackAction,
} from "./actions";
import { useVoiceAgent } from "@/components/voice-agent/voice-dock";
import { useCalls } from "./call-dock";

/**
 * Calls, callbacks and voice notes in the Communication Hub's chats (docs/COMM-HUB.md "Calls, callbacks and voice
 * notes"), through its extension slots: the header's actions and the space under each message. These providers add to
 * any extensions from further out (they don't replace them), so later phases can wrap the same chat.
 */

/** Adds this provider's header actions and message footers to the ones already provided. */
function Extend({ headerActions, banner, messageFooter, callBack, callPerson, children }: {
  headerActions?: ReactNode;
  banner?: ReactNode;
  messageFooter?: (m: CommMessage) => ReactNode;
  callBack?: (e: CommCallEvent) => (() => void) | null;
  callPerson?: (p: CommPerson) => (() => void) | null;
  children: ReactNode;
}) {
  const parent = useCommExtensions();
  const value = useMemo<CommExtensions>(
    () => ({
      ...parent,
      callBack: callBack ?? parent.callBack,
      callPerson: callPerson ?? parent.callPerson,
      banner: parent.banner || banner ? <>{parent.banner}{banner}</> : undefined,
      headerActions: parent.headerActions || headerActions ? <>{parent.headerActions}{headerActions}</> : undefined,
      messageFooter:
        parent.messageFooter || messageFooter
          ? (m) => {
              const a = parent.messageFooter?.(m);
              const b = messageFooter?.(m);
              return a || b ? <>{a}{b}</> : null;
            }
          : undefined,
    }),
    [parent, headerActions, banner, messageFooter, callBack, callPerson],
  );
  return <CommExtensionsContext.Provider value={value}>{children}</CommExtensionsContext.Provider>;
}

/** A chat's callback cards by message, kept live with the chat's own Realtime pings (and a poll). */
function useCallbacks(conversationId: string, initial: CallbackCard[]) {
  const [cards, setCards] = useState(initial);
  const loading = useRef(false);
  const reload = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    try {
      const r = await listCallbacksAction(conversationId);
      if (r.ok) setCards(r.data);
    } finally {
      loading.current = false;
    }
  }, [conversationId]);
  const connected = useCommChannel(`comm-${conversationId}`, { onChange: () => void reload() });
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && void reload(), connected ? 60_000 : 15_000);
    return () => clearInterval(t);
  }, [connected, reload]);
  const byMessage = useMemo(() => new Map(cards.map((c) => [c.messageId, c])), [cards]);
  // A request that just arrived (its message is in before its card): read the cards again, once per message.
  const checked = useRef(new Set<string>());
  const missing = useCallback(
    (messageId: string) => {
      if (checked.current.has(messageId)) return;
      checked.current.add(messageId);
      queueMicrotask(() => void reload());
    },
    [reload],
  );
  return { byMessage, reload, missing };
}

const STATUS_TONE = { pending: "warning", scheduled: "brand", done: "success", cancelled: "neutral" } as const;
const STATUS_LABEL = { pending: "Pending", scheduled: "Scheduled", done: "Done", cancelled: "Cancelled" } as const;

/** Callback times are on the account's clock (as in the request's message), never the viewer's device. */
const FALLBACK_ZONE = "Asia/Kolkata";
/** The next quarter hour, at least 30 minutes away. */
function soon() {
  const d = new Date(Date.now() + 30 * 60_000);
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
  return d;
}

/** The live card under a callback request: its status, and (for the agency's team) "Call back now" and "Schedule". */
function CallbackCardView({ card, me, agency, onChanged }: { card: CallbackCard; me: string; agency: boolean; onChanged: () => void }) {
  const calls = useCalls();
  const zone = useCommPane()?.conversation.timeZone ?? FALLBACK_ZONE;
  const [scheduling, setScheduling] = useState(false);
  const [at, setAt] = useState(() => zonedInputValue(new Date(card.preferredAt), zone));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const open = card.status === "pending" || card.status === "scheduled";
  const update = async (status: CallbackCard["status"], scheduledFor: string | null = null) => {
    setPending(true);
    const r = await updateCallbackAction(card.id, status, scheduledFor);
    setPending(false);
    if (!r.ok) return setError(r.error);
    setError(null);
    setScheduling(false);
    onChanged();
  };
  return (
    <div data-callback-card={card.status} className="mt-1.5 max-w-md rounded-xl border border-line bg-surface p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <PhoneCall className="size-4 text-brand" aria-hidden />
        <span className="font-medium text-ink">Callback request</span>
        <Badge tone={STATUS_TONE[card.status]}>{STATUS_LABEL[card.status]}</Badge>
      </div>
      <p className="mt-1 text-muted">
        {card.status === "scheduled" && card.scheduledFor
          ? <>Scheduled for <span className="text-ink">{formatInZone(card.scheduledFor, zone)}</span></>
          : <>Preferred time: <span className="text-ink">{formatInZone(card.preferredAt, zone)}</span></>}
        {card.assigneeName && open ? <> · for {card.assigneeName}</> : null}
        {card.status === "done" && card.doneByName ? <> · called back by {card.doneByName}</> : null}
      </p>
      {agency && open ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            size="sm"
            disabled={!calls || calls.busy || !card.requestedBy}
            onClick={() => void calls?.callBack(card.id, { name: card.requesterName, onError: setError })}
          >
            <Phone /> Call back now
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setScheduling((s) => !s)} aria-expanded={scheduling}>
            <CalendarClock /> Schedule
          </Button>
          <DropdownMenu trigger={<Button size="sm" variant="ghost" aria-label="More callback actions">More</Button>}>
            <DropdownItem onSelect={() => void update("done")}><Check /> Mark done</DropdownItem>
            <DropdownItem onSelect={() => void update("cancelled")}><X /> Cancel request</DropdownItem>
          </DropdownMenu>
        </div>
      ) : !agency && open && card.requestedBy === me ? (
        <button type="button" onClick={() => void update("cancelled")} disabled={pending} className="mt-2 text-xs font-medium text-muted underline-offset-2 hover:text-ink hover:underline">
          Cancel my request
        </button>
      ) : agency && !open ? (
        <button type="button" onClick={() => void update("pending")} disabled={pending} className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-ink">
          <RotateCcw className="size-3" /> Reopen
        </button>
      ) : null}
      {scheduling ? (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const when = fromZonedInput(at, zone);
            if (!when) return setError("Pick a time.");
            void update("scheduled", when.toISOString());
          }}
        >
          <div>
            <Label htmlFor={`cb-at-${card.id}`}>Call them at ({zoneLabel(zone)})</Label>
            <Input id={`cb-at-${card.id}`} type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} required className="w-56" />
          </div>
          <Button size="sm" type="submit" disabled={pending}>Save</Button>
        </form>
      ) : null}
      {error ? <p role="alert" className="mt-2 text-xs text-danger">{error}</p> : null}
    </div>
  );
}

// ── The client's side (Team Chat) ────────────────────────────────────────────────────────────────────────────────

const STATE_DOT: Record<CallAvailability["state"], string> = {
  online: "bg-success",
  busy: "bg-warning",
  offline: "bg-subtle",
  after_hours: "bg-subtle",
  disabled: "bg-subtle",
};

/**
 * The client's Team Chat: "Call Account Manager" with their live status. When two or more of the agency's people take
 * this client's calls it's a list of them (name and status) to pick from; with one, one click rings them; with none,
 * there's no button. When the person can't answer (Busy, Offline, after hours, or 45 seconds of ringing): "Request a
 * callback" or "Send a voice note" instead. Callback cards under their messages. The database refuses a call to anyone
 * who isn't on that list (app.comm_call_start).
 */
export function ClientCallExtensions({ subAccountId, conversationId, me, timeZone, initialAvailability, initialCallbacks, agent = null, children }: {
  subAccountId: string;
  /** The agency's Account Manager that always answers (docs/VOICE-AGENT.md); null: it isn't on here. */
  agent?: VoiceAgentCard | null;
  /** The account's time zone: the callback form asks for a time on its clock. */
  timeZone: string;
  conversationId: string;
  me: string;
  initialAvailability: CallAvailability | null;
  initialCallbacks: CallbackCard[];
  children: ReactNode;
}) {
  const calls = useCalls();
  const voice = useVoiceAgent();
  const [availability, setAvailability] = useState(initialAvailability);
  const [fallback, setFallback] = useState<{ who: string; why: string } | null>(null);
  const { byMessage, reload, missing } = useCallbacks(conversationId, initialCallbacks);

  // Their status follows them (every 30 s while the chat is open).
  useEffect(() => {
    const t = setInterval(async () => {
      if (document.visibilityState !== "visible") return;
      const r = await callAvailabilityAction(subAccountId);
      if (r.ok) setAvailability(r.data);
    }, 30_000);
    return () => clearInterval(t);
  }, [subAccountId]);

  const people = availability?.people ?? [];
  const managerName = availability?.manager?.name ?? "your Account Manager";
  const call = (p: CallablePerson) => {
    const first = p.name.split(" ")[0];
    if (p.state !== "online") {
      return setFallback({
        who: p.name,
        why: p.state === "after_hours" ? `${first} takes calls ${p.hours ? formatCallHours(p.hours) : "in office hours"}.` : `${first} is ${p.state === "busy" ? "busy" : "offline"} right now.`,
      });
    }
    void calls?.placeCall(subAccountId, {
      name: p.name,
      calleeId: p.id,
      manager: p.manager,
      onFallback: (_reason, why) => {
        setFallback({ who: p.name, why });
        void callAvailabilityAction(subAccountId).then((r) => r.ok && setAvailability(r.data));
      },
    });
  };

  const busy = !calls || calls.busy || !!voice?.busy;
  const only = people.length === 1 && !agent ? people[0]! : null;
  const headerActions = agent && !people.length ? (
    <Button size="sm" onClick={() => voice?.call(subAccountId, agent)} disabled={busy} data-call-agent>
      <Phone />
      <span className="hidden sm:inline">Call Account Manager</span>
      <span className="sm:hidden">Call</span>
      <CallStateMark state="online" />
    </Button>
  ) : only ? (
    <Button size="sm" variant={only.state === "online" ? "primary" : "secondary"} onClick={() => call(only)} disabled={busy} data-call-manager={only.state}
      title={only.hours ? `Calls: ${formatCallHours(only.hours)}` : undefined}>
      <Phone />
      <span className="hidden sm:inline">{only.manager ? "Call Account Manager" : `Call ${only.name.split(" ")[0]}`}</span>
      <span className="sm:hidden">Call</span>
      <CallStateMark state={only.state} />
    </Button>
  ) : people.length ? (
    <DropdownMenu
      className="min-w-64"
      trigger={
        <Button size="sm" variant={agent || people.some((p) => p.state === "online") ? "primary" : "secondary"} disabled={busy} data-call-manager="menu" aria-label="Call Account Manager">
          <Phone />
          <span className="hidden sm:inline">Call Account Manager</span>
          <span className="sm:hidden">Call</span>
          <ChevronDown className="size-3.5" />
        </Button>
      }
    >
      {agent ? (
        <DropdownItem onSelect={() => voice?.call(subAccountId, agent)}>
          <span className="flex min-w-0 flex-1 items-center gap-2" data-call-pick="agent">
            <Avatar name={agent.name} src={agent.avatar || null} size="sm" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{agent.name}</span>
              {agent.name === "Account Manager" ? null : <span className="block text-xs text-muted">Account Manager</span>}
            </span>
            <span className="ml-auto pl-3 text-muted"><CallStateMark state="online" /></span>
          </span>
        </DropdownItem>
      ) : null}
      {people.map((p) => (
        <DropdownItem key={p.id} onSelect={() => call(p)}>
          <span className="flex min-w-0 flex-1 items-center" data-call-pick={p.id} data-state={p.state}>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{p.name}</span>
              {p.manager ? <span className="block text-xs text-muted">Your Account Manager</span> : null}
            </span>
            <span className="ml-auto pl-3 text-muted"><CallStateMark state={p.state} /></span>
          </span>
        </DropdownItem>
      ))}
    </DropdownMenu>
  ) : null;

  const messageFooter = useCallback(
    (m: CommMessage) => {
      const card = byMessage.get(m.id);
      if (card) return <CallbackCardView card={card} me={me} agency={false} onChanged={() => void reload()} />;
      if (m.body.startsWith("Requested a callback for ")) missing(m.id);
      return null;
    },
    [byMessage, me, reload, missing],
  );

  // A call line they were on: Call back rings the person it was with, or their Account Manager if that one doesn't take
  // calls (with the same callback / voice note fallback).
  const callBack = useCallback(
    (e: CommCallEvent) => {
      if (e.agent && agent) return e.caller === me || e.callee === me ? () => voice?.call(subAccountId, agent) : null;
      const p = calls && (e.caller === me || e.callee === me) ? callableFor(people, e.caller === me ? e.callee : e.caller) : null;
      return p ? () => call(p) : null;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `call` and `people` come from the latest availability
    [calls, me, availability, voice, agent],
  );
  // A person's card: Call, on the people who take their calls (nobody else at the agency).
  const callPerson = useCallback(
    (person: CommPerson) => {
      const p = calls ? people.find((x) => x.id === person.id) : null;
      return p ? () => call(p) : null;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `call` and `people` come from the latest availability
    [calls, availability],
  );

  return (
    <Extend headerActions={headerActions} messageFooter={messageFooter} callBack={callBack} callPerson={callPerson}>
      {children}
      <FallbackDialog
        open={fallback !== null}
        who={fallback?.who ?? managerName}
        reason={fallback?.why ?? ""}
        managerName={managerName}
        subAccountId={subAccountId}
        timeZone={timeZone}
        onClose={() => setFallback(null)}
        onSent={() => void reload()}
      />
    </Extend>
  );
}

/** A person's status, with its dot. */
function CallStateMark({ state }: { state: CallAvailability["state"] }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs font-normal opacity-90">
      <span className={cn("size-2 rounded-full", STATE_DOT[state])} aria-hidden />
      {CALL_STATE_LABELS[state]}
    </span>
  );
}

/** Whom a client's "Call back" rings: that person when they take calls, else the Account Manager (else whoever does). */
export const callableFor = <T extends Pick<CallablePerson, "id" | "manager">>(people: T[], id: string): T | null => people.find((p) => p.id === id) ?? people.find((p) => p.manager) ?? people[0] ?? null;

/** "Request a callback" or "Send a voice note" (both go to the Account Manager), when the person called can't answer. */
function FallbackDialog({ open, who, reason, managerName, subAccountId, timeZone, onClose, onSent }: {
  open: boolean;
  who: string;
  reason: string;
  managerName: string;
  subAccountId: string;
  timeZone: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const [tab, setTab] = useState<"callback" | "voice">("callback");
  const [done, setDone] = useState<string | null>(null);
  const close = () => {
    setDone(null);
    setTab("callback");
    onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()} title={`${who.split(" ")[0]} can't take your call right now`} description={reason || undefined}>
      {done ? (
        <div className="space-y-4" role="status">
          <p className="text-sm text-ink">{done}</p>
          <div className="flex justify-end"><Button onClick={close}>Done</Button></div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="inline-flex rounded-lg bg-surface-muted p-1 text-sm font-medium" role="tablist">
            {(["callback", "voice"] as const).map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                className={cn("inline-flex items-center gap-1.5 rounded-md px-3 py-1.5", tab === k ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}>
                {k === "callback" ? <><CalendarClock className="size-4" /> Request a callback</> : <><Mic className="size-4" /> Send a voice note</>}
              </button>
            ))}
          </div>
          {tab === "callback" ? (
            <CallbackForm subAccountId={subAccountId} timeZone={timeZone} onDone={() => { onSent(); setDone(`We've let ${managerName} know. You'll see the request in # General.`); }} />
          ) : (
            <VoiceNoteRecorder subAccountId={subAccountId} onDone={() => { onSent(); setDone(`Your voice note is in # General, and ${managerName} has been told.`); }} />
          )}
        </div>
      )}
    </Dialog>
  );
}

function CallbackForm({ subAccountId, timeZone, onDone }: { subAccountId: string; timeZone: string; onDone: () => void }) {
  const [at, setAt] = useState(() => zonedInputValue(soon(), timeZone));
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const when = fromZonedInput(at, timeZone);
        if (!when) return setError("Pick a time.");
        setPending(true);
        const r = await requestCallbackAction({ subAccountId, preferredAt: when.toISOString(), note });
        setPending(false);
        if (!r.ok) return setError(r.error);
        onDone();
      }}
    >
      <div>
        <Label htmlFor="callback-at">When should they call you? ({zoneLabel(timeZone)})</Label>
        <Input id="callback-at" type="datetime-local" value={at} min={zonedInputValue(new Date(), timeZone)} onChange={(e) => setAt(e.target.value)} required />
      </div>
      <div>
        <Label htmlFor="callback-note" hint="Optional">What's it about?</Label>
        <Textarea id="callback-note" rows={3} maxLength={CALLBACK_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} placeholder="A quick question about this week's ads" />
      </div>
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}><PhoneCall /> {pending ? "Sending…" : "Request callback"}</Button>
      </div>
    </form>
  );
}

/** Records in the browser, plays it back, and sends it (checked by its bytes on the server, then kept in the Library). */
export function VoiceNoteRecorder({ subAccountId, onDone }: { subAccountId: string; onDone: () => void }) {
  const [state, setState] = useState<"idle" | "starting" | "recording" | "recorded" | "sending">("idle");
  const [error, setError] = useState<string | null>(null);
  const [ms, setMs] = useState(0);
  const [clip, setClip] = useState<{ blob: Blob; url: string; ms: number } | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const started = useRef(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopTimer = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => () => {
    stopTimer();
    if (rec.current?.state === "recording") rec.current.stop();
    rec.current?.stream.getTracks().forEach((t) => t.stop());
  }, []);
  useEffect(() => () => {
    if (clip) URL.revokeObjectURL(clip.url);
  }, [clip]);

  const start = async () => {
    setError(null);
    const media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
    if (!media?.getUserMedia) return setError(microphoneProblem("unsupported"));
    const type = recorderType();
    if (!type) return setError("This browser can't record voice notes. Try Chrome, Safari, Edge or Firefox.");
    // A browser that lists its devices but no microphone: say so instead of waiting on a prompt that can't work.
    try {
      const devices = await media.enumerateDevices();
      if (devices.length > 0 && !devices.some((d) => d.kind === "audioinput")) return setError(microphoneProblem("no-device"));
    } catch {
      // Some browsers won't list devices; getUserMedia below still says what's wrong.
    }
    setState("starting");
    let stream: MediaStream;
    try {
      stream = await media.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      setState("idle");
      return setError(microphoneProblem(e instanceof Error ? e.name : null));
    }
    if (!stream.getAudioTracks().length) {
      stream.getTracks().forEach((t) => t.stop());
      setState("idle");
      return setError(microphoneProblem("no-device"));
    }
    const chunks: Blob[] = [];
    let r: MediaRecorder;
    try {
      r = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 48_000 });
      rec.current = r;
      r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      r.onstop = () => {
        stopTimer();
        stream.getTracks().forEach((t) => t.stop());
        const length = Date.now() - started.current;
        const blob = new Blob(chunks, { type: r.mimeType || type });
        setClip({ blob, url: URL.createObjectURL(blob), ms: Math.min(length, VOICE_NOTE_MAX_MS) });
        setState("recorded");
      };
      started.current = Date.now();
      setMs(0);
      r.start(1000);
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      setState("idle");
      return setError("The recording couldn't start in this browser. Please try again, or use Chrome, Safari, Edge or Firefox.");
    }
    setState("recording");
    timer.current = setInterval(() => {
      const t = Date.now() - started.current;
      setMs(t);
      if (t >= VOICE_NOTE_MAX_MS && r.state === "recording") r.stop();
    }, 250);
  };
  const stop = () => rec.current?.state === "recording" && rec.current.stop();
  const send = async () => {
    if (!clip) return;
    setState("sending");
    setError(null);
    try {
      const up = await startVoiceNoteAction(subAccountId, clip.blob.type);
      if (!up.ok) throw new Error(up.error);
      const res = await fetch(up.data.url, { method: "PUT", headers: up.data.headers, body: clip.blob });
      if (!res.ok) throw new Error("The voice note didn't upload. Please try again.");
      const sent = await sendVoiceNoteAction(subAccountId, { storage: up.data.storage, path: up.data.path, mime: up.data.mime, durationMs: clip.ms });
      if (!sent.ok) throw new Error(sent.error);
      setClip(null);
      setState("idle");
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The voice note didn't send.");
      setState("recorded");
    }
  };

  return (
    <div className="space-y-3" data-voice-recorder={state}>
      <p className="text-sm text-muted">Up to {VOICE_NOTE_MAX_MS / 60_000} minutes. It's posted in # General and kept in your Library.</p>
      <div className="flex min-h-14 items-center gap-3 rounded-xl border border-line bg-surface-muted/60 p-3">
        {state === "recording" ? (
          <>
            <span className="size-3 animate-pulse rounded-full bg-danger" aria-hidden />
            <span className="font-mono text-sm text-ink" aria-live="polite">{formatCallDuration(ms)}</span>
            <Button size="sm" variant="secondary" onClick={stop} className="ml-auto"><Square /> Stop</Button>
          </>
        ) : clip ? (
          <>
            <audio src={clip.url} controls className="h-10 min-w-0 flex-1" aria-label="Your voice note" />
            <Button size="sm" variant="ghost" onClick={() => { setClip(null); void start(); }} disabled={state === "sending"} aria-label="Record again"><RotateCcw /></Button>
          </>
        ) : state === "starting" ? (
          <>
            <Button size="sm" disabled><Mic /> Waiting for the microphone…</Button>
            <span className="text-xs text-muted">If your browser asks, choose Allow.</span>
          </>
        ) : (
          <Button size="sm" onClick={() => void start()}><Mic /> Start recording</Button>
        )}
      </div>
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <div className="flex justify-end">
        <Button onClick={() => void send()} disabled={!clip || state === "sending"}><Send /> {state === "sending" ? "Sending…" : "Send voice note"}</Button>
      </div>
    </div>
  );
}

// ── The agency's side (Client Hub) ───────────────────────────────────────────────────────────────────────────────

/**
 * A client's chat in the Client Hub: callback cards with "Call back now" and "Schedule", and (for teammates who take
 * client calls) their own Online / Busy / Offline in the header.
 */
export function HubCallExtensions({ agencyId, subAccountId, conversationId, me, callsEnabled, teamCalls, initialStatus, initialCallbacks, children }: {
  agencyId: string;
  subAccountId: string;
  conversationId: string;
  me: string;
  callsEnabled: boolean;
  /** Whether this person can call teammates (the agency-wide team; not someone who only has some clients). */
  teamCalls: boolean;
  initialStatus: CallStatus;
  initialCallbacks: CallbackCard[];
  children: ReactNode;
}) {
  const { byMessage, reload, missing } = useCallbacks(conversationId, initialCallbacks);
  const messageFooter = useCallback(
    (m: CommMessage) => {
      const card = byMessage.get(m.id);
      if (card) return <CallbackCardView card={card} me={me} agency onChanged={() => void reload()} />;
      if (m.body.startsWith("Requested a callback for ")) missing(m.id);
      return null;
    },
    [byMessage, me, reload, missing],
  );
  const callBack = useClientCallBack(subAccountId);
  const calls = useCalls();
  const callPerson = useCallback(
    (p: CommPerson) =>
      !calls ? null
      : p.side === "client" ? () => void calls.callClient(subAccountId, p.id, { name: p.name })
      : p.side === "agency" && teamCalls && p.id !== me ? () => void calls.callTeammate(agencyId, p.id, { name: p.name })
      : null,
    [calls, subAccountId, agencyId, teamCalls, me],
  );
  const headerActions = (
    <>
      <CallClientButton subAccountId={subAccountId} />
      {callsEnabled ? <CallStatusPicker agencyId={agencyId} initial={initialStatus} /> : null}
    </>
  );
  return <Extend headerActions={headerActions} messageFooter={messageFooter} callBack={callBack} callPerson={callPerson}>{children}</Extend>;
}

// ── The agency's own chats ───────────────────────────────────────────────────────────────────────────────────────

/** A chat's live huddle: read when the chat's Realtime ping comes, every few seconds without one. `mine`: a My team chat, which pings on this person's own private channel. */
function useHuddle(conversationId: string, on: boolean, mine: string | null) {
  const [huddle, setHuddle] = useState<Huddle | null>(null);
  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/comm-calls/huddle?conversation=${conversationId}`, { cache: "no-store" });
      if (res.ok && res.headers.get("content-type")?.includes("application/json")) setHuddle(((await res.json()) as { huddle: Huddle | null }).huddle);
    } catch {
      // The next look tries again.
    }
  }, [conversationId]);
  const shared = useCommChannel(on && !mine ? `comm-${conversationId}` : null, { onChange: () => void load() });
  const own = useMyTeamChannel(on ? mine : null, { onChange: (id) => id === conversationId && void load() });
  const connected = shared || own;
  useEffect(() => {
    if (!on) return;
    void load();
    const look = () => document.visibilityState === "visible" && void load();
    const t = setInterval(look, connected ? 20_000 : 5_000);
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", look);
    };
  }, [on, connected, load]);
  return { huddle, load };
}

/**
 * Internal Team, a group or a direct message (docs/COMM-HUB.md "Group calls, huddles and team calls"): Call in a direct
 * message, Huddle in the others with a banner while one is on, and Call on every teammate's card. Clients never open
 * these chats, and the database gives them nothing of these calls.
 *
 * Also a client account's My team channel or direct message (`subAccountId`; docs/COMM-HUB.md "My team"), where the
 * people are the account's own, there's a video call button too, and the agency gets nothing of the calls.
 *
 * And an internal workspace's Team Chat (`workspace`; docs/COMM-HUB.md "Internal workspaces"), for everyone who opens
 * it: a huddle in the shared chat, voice and video calls between the people on its team. No Account Manager here.
 */
export function InternalCallExtensions({ agencyId, subAccountId = "", conversationId, kind, title, me, otherUserId, archived, workspace = false, children }: {
  agencyId: string;
  subAccountId?: string;
  conversationId: string;
  kind: CommKind;
  title: string;
  me: string;
  /** A direct message's other person. */
  otherUserId: string | null;
  archived: boolean;
  workspace?: boolean;
  children: ReactNode;
}) {
  const calls = useCalls();
  const [error, setError] = useState<string | null>(null);
  const myTeam = isMyTeamKind(kind);
  const isDm = kind === "dm" || kind === "account_dm" || kind === "client_dm";
  const canHuddle = !isDm && !archived;
  const { huddle, load } = useHuddle(conversationId, canHuddle, myTeam ? me : null);
  const ring = useCallback(
    (id: string, name: string, video = false) => {
      setError(null);
      if (workspace) void calls?.callWorkspace(subAccountId, [{ id, name }], { video, onError: setError });
      else if (myTeam) void calls?.callMember(subAccountId, id, { name, video, onError: setError });
      else void calls?.callTeammate(agencyId, id, { name, onError: setError });
    },
    [calls, agencyId, myTeam, subAccountId, workspace],
  );
  const inIt = calls?.huddleIn === conversationId;
  const join = () => {
    setError(null);
    void calls?.joinHuddle(conversationId, { title, onError: setError });
  };
  // Joined or left here: the banner follows at once.
  useEffect(() => {
    if (canHuddle) void load();
  }, [canHuddle, inIt, load]);

  const headerActions = !calls ? null : isDm && otherUserId ? (
    archived ? null : (
      <>
        <Button size="sm" variant="secondary" onClick={() => ring(otherUserId, title)} disabled={calls.busy} data-call-teammate={otherUserId} title={`Call ${title}`} aria-label={`Call ${title}`}>
          <Phone /> <span className="hidden sm:inline">Call</span>
        </Button>
        {myTeam || workspace ? (
          <Button size="sm" variant="secondary" onClick={() => ring(otherUserId, title, true)} disabled={calls.busy} data-video-call={otherUserId} title={`Video call ${title}`} aria-label={`Video call ${title}`}>
            <Video /> <span className="hidden sm:inline">Video</span>
          </Button>
        ) : null}
      </>
    )
  ) : canHuddle && !huddle ? (
    <Button size="sm" variant="secondary" onClick={join} disabled={calls.busy} data-huddle-start title={workspace ? "Start a huddle with your team" : myTeam ? "Start a huddle with this channel" : "Start a voice huddle with this chat"}>
      <Headphones /> <span className="hidden sm:inline">Huddle</span>
    </Button>
  ) : null;
  const banner = (
    <>
      {error ? (
        <p role="alert" className="flex items-center justify-between gap-2 border-b border-danger/20 bg-danger/5 px-4 py-2 text-sm text-danger">
          {error}
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss"><X className="size-4" /></button>
        </p>
      ) : null}
      {huddle && canHuddle ? (
        <div role="status" data-huddle-banner={huddle.id} className="flex items-center gap-2 border-b border-success/20 bg-success/10 px-3 py-2 text-sm sm:px-4">
          <Headphones className="size-4 shrink-0 text-success" aria-hidden />
          <p className="min-w-0 flex-1 truncate text-ink">
            <span className="font-medium">Huddle</span>
            <span className="text-muted"> · {huddle.people.map((p) => (p.id === me ? "You" : p.name.split(" ")[0])).join(", ")}</span>
          </p>
          {inIt ? (
            <span className="shrink-0 text-xs font-medium text-success">You&apos;re in</span>
          ) : huddle.people.length >= CALL_MAX_PEOPLE && !huddle.mine ? (
            <span className="shrink-0 text-xs text-muted">Full</span>
          ) : (
            <Button size="sm" onClick={join} disabled={!calls || calls.busy} data-huddle-join>Join</Button>
          )}
        </div>
      ) : null}
    </>
  );
  const callPerson = useCallback((p: CommPerson) => (calls && p.side === (myTeam || workspace ? "account" : "agency") && p.id !== me ? () => ring(p.id, p.name) : null), [calls, me, myTeam, workspace, ring]);
  const callBack = useCallback(
    (e: CommCallEvent) => {
      if (!calls || (e.caller !== me && e.callee !== me)) return null;
      return e.caller === me ? () => ring(e.callee, e.callee_name) : () => ring(e.caller, e.caller_name);
    },
    [calls, me, ring],
  );
  return <Extend headerActions={headerActions} banner={banner} callBack={callBack} callPerson={callPerson}>{children}</Extend>;
}

/** The client's person on a call (the caller when they called, the callee when the team did). */
export function clientSideOf(c: { direction: CommCallEvent["direction"]; caller: { id: string; name: string }; callee: { id: string; name: string } }) {
  return c.direction === "to_agency" ? c.caller : c.callee;
}

/** For the agency's team: Call back on a call line rings that client person. */
function useClientCallBack(subAccountId: string) {
  const calls = useCalls();
  return useCallback(
    (e: CommCallEvent) => {
      if (!calls) return null;
      const p = clientSideOf({ direction: e.direction, caller: { id: e.caller, name: e.caller_name }, callee: { id: e.callee, name: e.callee_name } });
      return () => void calls.callClient(subAccountId, p.id, { name: p.name });
    },
    [calls, subAccountId],
  );
}

/** The Client Hub's Call button: rings one of the client's people (a menu when there are several). */
function CallClientButton({ subAccountId }: { subAccountId: string }) {
  const calls = useCalls();
  const pane = useCommPane();
  const people = (pane?.conversation.people ?? []).filter((p) => p.side === "client" && p.current);
  if (!calls || !people.length) return null;
  const ring = (p: { id: string; name: string }) => void calls.callClient(subAccountId, p.id, { name: p.name });
  if (people.length === 1) {
    const p = people[0]!;
    return (
      <Button size="sm" variant="secondary" onClick={() => ring(p)} disabled={calls.busy} data-call-client={p.id} title={`Call ${p.name}`}>
        <Phone /> <span className="hidden sm:inline">Call</span>
      </Button>
    );
  }
  return (
    <DropdownMenu
      trigger={
        <Button size="sm" variant="secondary" disabled={calls.busy} data-call-client="menu" aria-label="Call someone at this client">
          <Phone /> <span className="hidden sm:inline">Call</span> <ChevronDown className="size-3.5" />
        </Button>
      }
    >
      {people.map((p) => (
        <DropdownItem key={p.id} onSelect={() => ring(p)} data-call-person={p.id}>
          <span className={cn("size-2 rounded-full", p.online ? "bg-success" : "bg-subtle")} aria-hidden />
          <span className="min-w-0 truncate">{p.name}</span>
          {p.label ? <span className="ml-auto text-xs text-muted">{p.label}</span> : null}
        </DropdownItem>
      ))}
    </DropdownMenu>
  );
}

const STATUS_DOT: Record<CallStatus, string> = { online: "bg-success", busy: "bg-warning", offline: "bg-subtle" };

/** Your own Online / Busy / Offline for client calls. `hours` ("10 AM–7 PM") spells it out: "Calls on · 10 AM–7 PM". */
export function CallStatusPicker({ agencyId, initial, hours }: { agencyId: string; initial: CallStatus; hours?: string }) {
  const [status, setStatus] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const pick = async (s: CallStatus) => {
    const before = status;
    setStatus(s);
    const r = await setCallStatusAction(agencyId, s);
    if (!r.ok) {
      setStatus(before);
      setError(r.error);
    } else setError(null);
  };
  return (
    <DropdownMenu
      trigger={
        <button type="button" className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted hover:bg-surface-muted hover:text-ink" aria-label={`Calls: ${CALL_STATE_LABELS[status]}`} title={error ?? "Your status for client calls"} data-call-status={status}>
          <span className={cn("size-2 rounded-full", STATUS_DOT[status])} aria-hidden />
          <Phone className="size-3.5" />
          <span className="hidden sm:inline">{hours ? (status === "online" ? `Calls on · ${hours}` : `Calls: ${CALL_STATE_LABELS[status]}`) : CALL_STATE_LABELS[status]}</span>
        </button>
      }
    >
      {(["online", "busy", "offline"] as const).map((s) => (
        <DropdownItem key={s} onSelect={() => void pick(s)}>
          <span className={cn("size-2 rounded-full", STATUS_DOT[s])} aria-hidden /> {CALL_STATE_LABELS[s]}
          {s === status ? <Check className="ml-auto" /> : null}
        </DropdownItem>
      ))}
    </DropdownMenu>
  );
}
