"use client";

import { CALL_MAX_PEOPLE, type CallInvitee, type CallRoomKind } from "@asr/core/comm-calls-client";
import { ChevronDown, Circle, Headphones, MessageSquare, Mic, MicOff, Phone, PhoneOff, Send, Square, UserPlus, Video, VideoOff, Volume2, VolumeX, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/components/ui";

/**
 * The call screen (docs/COMM-HUB.md "Call screen"), like a phone's: full screen on phones, a tall centred panel on
 * bigger screens, with the person's initials, name, the call's state and big round buttons. It can be minimised to a
 * bar at the top (the phone's Back button does the same) and opened again. Only the look lives here; the call itself
 * is the call dock's.
 */

export type CallScreenPhase = "preparing" | "outgoing" | "incoming" | "connecting" | "connected" | "reconnecting";

/** One person on a call with more people. */
export type ScreenPerson = {
  id: string;
  /** "You" for this page's own person; `face` is always their name, for the initials. */
  name: string;
  face: string;
  client: boolean;
  muted: boolean;
  speaking: boolean;
  /** Their camera's picture while it's on (My team calls). */
  video: MediaStream | null;
  state: "connected" | "connecting" | "reconnecting" | "ringing" | "declined" | "missed";
};
/** "+ Add teammate" ("+ Add people" on an internal workspace's call, where there's one team): who can be added, and ringing one (null when it worked, else why not). */
export type AddPeople = { label: string; load: () => Promise<CallInvitee[] | string>; add: (userId: string) => Promise<string | null> };

/** The call's recording: the client only sees that it's on; the agency's side can start and stop it. */
export type ScreenRecording = { on: boolean; can: boolean; busy: boolean; error: string | null; onToggle: () => void };

/** The person's own camera, on calls between an account's own people. */
export type ScreenCamera = { on: boolean; busy: boolean; error: string | null; onToggle: () => void };

/** A camera's picture (its sound comes separately). Your own is mirrored, like a mirror. */
function Picture({ stream, mirror, label, className }: { stream: MediaStream; mirror?: boolean; label: string; className?: string }) {
  const el = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    if (!el.current) return;
    el.current.srcObject = stream;
    void el.current.play().catch(() => undefined);
  }, [stream]);
  return <video ref={el} autoPlay muted playsInline aria-label={label} data-call-video className={cn("bg-black object-cover", mirror && "-scale-x-100", className)} />;
}

/** Quick replies for "Decline with a message" (posted in the client's chat). */
export const CALL_QUICK_REPLIES = [
  "Can't talk right now. I'll call you back soon.",
  "I'm in a meeting. I'll call you back.",
  "Can you message me here instead?",
];

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

function RoundButton({ label, onClick, tone, pressed, disabled, children, big }: {
  label: string;
  onClick: () => void;
  tone: "accept" | "end" | "plain";
  pressed?: boolean;
  disabled?: boolean;
  big?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      className="group flex flex-col items-center gap-2 text-sm font-medium text-white/90 disabled:opacity-50"
    >
      <span
        className={cn(
          "grid place-items-center rounded-full transition-transform group-active:scale-95",
          big ? "size-[4.5rem]" : "size-16",
          tone === "accept" && "bg-green-500 text-white shadow-lg shadow-green-500/30",
          tone === "end" && "bg-red-500 text-white shadow-lg shadow-red-500/30",
          tone === "plain" && (pressed ? "bg-white text-zinc-900" : "bg-white/15 text-white group-hover:bg-white/25"),
        )}
      >
        {children}
      </span>
      <span>{label}</span>
    </button>
  );
}

/** The red dot everyone on a recorded call sees. */
function RecordingMark({ short }: { short: boolean }) {
  return (
    <span role="status" data-call-recording className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-black/30 px-2.5 py-1 text-xs font-medium text-white">
      <span className="size-2 animate-pulse rounded-full bg-red-500" aria-hidden />
      {short ? "Recording" : "This call is being recorded"}
    </span>
  );
}

const PERSON_NOTE: Record<ScreenPerson["state"], string> = {
  connected: "",
  connecting: "Connecting…",
  reconnecting: "Reconnecting…",
  ringing: "Ringing…",
  declined: "Can't join now",
  missed: "No answer",
};

/** Who is on the call: a ring around whoever is speaking, a crossed microphone on whoever is muted. */
function PeopleGrid({ people }: { people: ScreenPerson[] }) {
  return (
    <ul className={cn("grid w-full max-w-xs grid-cols-2 items-end gap-x-3 gap-y-5", !people.some((p) => p.video) && "sm:grid-cols-3")} aria-label="On this call" data-call-people>
      {people.map((p) => {
        const here = p.state === "connected";
        return (
          <li key={p.id} className="flex min-w-0 flex-col items-center gap-1.5 text-center" data-call-participant={p.id} data-state={p.state} data-speaking={p.speaking ? "true" : "false"}>
            <span className={cn("relative grid place-items-center bg-gradient-to-br from-brand to-brand/60 text-xl font-semibold ring-offset-2 ring-offset-zinc-900 transition-shadow", p.video ? "aspect-[4/3] w-full rounded-2xl" : "size-16 rounded-full", p.speaking && here && "ring-3 ring-green-400", !here && "opacity-50", p.state === "ringing" && "animate-pulse")}>
              {p.video ? <Picture stream={p.video} mirror={p.name === "You"} label={`${p.name === "You" ? "Your" : `${p.face}'s`} video`} className="absolute inset-0 size-full rounded-2xl" /> : initials(p.face)}
              {p.muted ? (
                <span className="absolute -right-0.5 -bottom-0.5 grid size-6 place-items-center rounded-full bg-zinc-700" title="Muted">
                  <MicOff className="size-3.5" aria-label="Muted" />
                </span>
              ) : null}
            </span>
            <span className="w-full truncate text-sm font-medium">{p.name}</span>
            <span className="-mt-1.5 w-full truncate text-xs text-white/60">{PERSON_NOTE[p.state] || (p.speaking ? "Speaking" : p.client ? "Client" : "")}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** Whom you can add to the call: on a client call teammates first, then the client's other people; else one list. */
function AddPeoplePanel({ add, onClose }: { add: AddPeople; onClose: () => void }) {
  const [list, setList] = useState<CallInvitee[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const load = useRef(add.load);
  load.current = add.load;
  useEffect(() => {
    let on = true;
    void load.current().then((r) => {
      if (!on) return;
      if (typeof r === "string") setError(r);
      else setList(r);
    });
    return () => {
      on = false;
    };
  }, []);
  const pick = async (id: string) => {
    setAdding(id);
    setError(null);
    const problem = await add.add(id);
    setAdding(null);
    if (problem) setError(problem);
    else onClose();
  };
  const group = (side: CallInvitee["side"], title: string | null) => {
    const people = list?.filter((p) => p.side === side) ?? [];
    if (!people.length) return null;
    return (
      <div>
        {title ? <p className="px-1 pb-1 text-xs font-medium text-white/50">{title}</p> : null}
        <ul className="space-y-1">
          {people.map((p) => (
            <li key={p.id}>
              <button type="button" disabled={p.busy || adding !== null} onClick={() => void pick(p.id)} data-add-person={p.id} className="flex w-full items-center gap-3 rounded-xl bg-white/10 px-3 py-2 text-left text-sm hover:bg-white/20 disabled:opacity-50">
                <span className="grid size-8 shrink-0 place-items-center rounded-full bg-white/15 text-xs font-semibold">{initials(p.name)}</span>
                <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-white/60">
                  <span className={cn("size-2 rounded-full", p.busy ? "bg-amber-400" : p.online ? "bg-green-400" : "bg-white/30")} aria-hidden />
                  {adding === p.id ? "Ringing…" : p.busy ? "On a call" : p.online ? "Online" : "Offline"}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col px-5 pb-4" data-add-people>
      <div className="flex items-center justify-between pb-2">
        <p className="text-sm font-medium text-white/80">Add someone to this call</p>
        <button type="button" onClick={onClose} aria-label="Back to the call" className="grid size-8 place-items-center rounded-full hover:bg-white/10">
          <X className="size-4" />
        </button>
      </div>
      {error ? <p role="alert" className="pb-2 text-sm text-amber-300">{error}</p> : null}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
        {list === null && !error ? <p className="text-sm text-white/60">Loading…</p> : null}
        {list?.length === 0 ? <p className="text-sm text-white/60">There&apos;s nobody else to add.</p> : null}
        {group("agency", "Your team")}
        {group("client", "Client")}
        {group("account", null)}
      </div>
      <p className="pt-2 text-xs text-white/50">Up to {CALL_MAX_PEOPLE} people on a call.</p>
    </div>
  );
}

export function CallScreen(props: {
  phase: CallScreenPhase;
  name: string;
  /** Their photo instead of their initials. */
  photo?: string | null;
  /** Something they should know about this call, under their name. */
  note?: string | null;
  subtitle: string;
  /** "is calling" / "is calling you back", for an incoming call. */
  incomingLabel: string;
  elapsed: string | null;
  ringingFor: string;
  muted: boolean;
  minimised: boolean;
  onMinimise: () => void;
  onRestore: () => void;
  onAccept: () => void;
  onDecline: () => void;
  /** Null where there's no chat to answer in. */
  onDeclineWithMessage: ((text: string) => void) | null;
  onHangUp: () => void;
  onToggleMute: () => void;
  /** What kind of call with more people this is (null: a client call). */
  kind: CallRoomKind | null;
  /** Who is on it, when there can be more than two. */
  people: ScreenPerson[] | null;
  /** "+ Add teammate" (the agency's side of a live client call) or "+ Add people" (an internal workspace's call). */
  add: AddPeople | null;
  /** The loudspeaker in the phone app, or the others' sound in a browser (calls with more people); null: no switch. */
  speaker: boolean | null;
  onToggleSpeaker: () => void;
  /** A client call's recording, once it's on (null: a team call or huddle, never recorded). */
  recording: ScreenRecording | null;
  /** The camera button (null: a voice-only call). */
  camera: ScreenCamera | null;
  /** The two pictures of a 1:1 My team call. */
  faces: { theirs: MediaStream | null; mine: MediaStream | null } | null;
}) {
  const { phase, name, subtitle, minimised, people } = props;
  const [adding, setAdding] = useState(false);
  const leave = people ? "Leave" : "Hang up";
  const here = people?.filter((p) => p.state !== "ringing" && p.state !== "declined" && p.state !== "missed").length ?? 0;
  const [replying, setReplying] = useState(false);
  const [custom, setCustom] = useState("");
  const panel = useRef<HTMLDivElement | null>(null);
  const incoming = phase === "incoming";
  const onCall = phase === "connecting" || phase === "connected" || phase === "reconnecting";

  useEffect(() => {
    if (!incoming) setReplying(false);
  }, [incoming]);
  useEffect(() => {
    if (!props.add) setAdding(false);
  }, [props.add]);
  // The screen takes focus when it opens, so keyboard and screen-reader users land on it.
  useEffect(() => {
    if (!minimised) panel.current?.focus();
  }, [minimised]);

  const status =
    phase === "preparing" ? "Calling…" :
    phase === "outgoing" ? `Ringing… ${props.ringingFor}` :
    incoming ? props.incomingLabel :
    phase === "connecting" ? "Connecting…" :
    phase === "reconnecting" ? "Reconnecting…" :
    props.elapsed ? <span data-call-timer>{props.elapsed}</span> : "Connected";

  if (minimised) {
    return (
      <div
        role="region"
        aria-label="Call"
        data-call-dock={phase}
        data-call-minimised=""
        className={cn(
          "fixed inset-x-0 top-0 z-[70] flex items-center gap-2 px-3 text-sm text-white shadow-md",
          "pt-[env(safe-area-inset-top)]",
          phase === "connected" ? "bg-green-600" : phase === "reconnecting" ? "bg-amber-600" : "bg-zinc-900",
        )}
      >
        <button type="button" onClick={props.onRestore} className="flex h-11 min-w-0 flex-1 items-center gap-2 text-left">
          {props.kind === "huddle" ? <Headphones className="size-4 shrink-0" /> : <Phone className={cn("size-4 shrink-0", incoming && "animate-pulse")} />}
          <span className="truncate font-medium">{name}</span>
          <span className="shrink-0 text-white/80" aria-live="polite">
            {status}
            {people ? ` · ${here} on the call` : null}
          </span>
          {props.recording?.on ? <RecordingMark short /> : null}
          <span className="ml-auto hidden shrink-0 text-white/70 sm:inline">Tap to return to the call</span>
        </button>
        {incoming ? (
          <>
            <button type="button" onClick={props.onDecline} aria-label="Decline" className="grid size-8 place-items-center rounded-full bg-red-500">
              <PhoneOff className="size-4" />
            </button>
            <button type="button" onClick={props.onAccept} aria-label="Accept" className="grid size-8 place-items-center rounded-full bg-green-500">
              <Phone className="size-4" />
            </button>
          </>
        ) : (
          <>
          {onCall ? (
            <button type="button" onClick={props.onToggleMute} aria-label={props.muted ? "Unmute" : "Mute"} aria-pressed={props.muted} className={cn("grid size-8 place-items-center rounded-full", props.muted ? "bg-white text-zinc-900" : "bg-white/20")}>
              {props.muted ? <MicOff className="size-4" /> : <Mic className="size-4" />}
            </button>
          ) : null}
          <button type="button" onClick={props.onHangUp} aria-label={phase === "outgoing" || phase === "preparing" ? "Cancel" : leave} className="grid size-8 place-items-center rounded-full bg-red-500">
            <PhoneOff className="size-4" />
          </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[70] flex justify-center bg-black/60 sm:items-center sm:p-6">
      <div
        ref={panel}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={props.kind === "huddle" ? `Huddle in ${name}` : `Call with ${name}`}
        data-call-dock={phase}
        data-call-room={props.kind ?? undefined}
        className={cn(
          "relative flex h-full w-full flex-col overflow-hidden bg-gradient-to-b from-zinc-800 via-zinc-900 to-zinc-950 text-white outline-none",
          "pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]",
          "sm:h-[min(42rem,calc(100dvh-3rem))] sm:max-w-sm sm:rounded-[2rem] sm:shadow-2xl",
        )}
      >
        <div className="flex items-center justify-between px-4 pt-4">
          <button type="button" onClick={props.onMinimise} aria-label="Minimise" className="grid size-10 place-items-center rounded-full text-white/80 hover:bg-white/10">
            <ChevronDown className="size-6" />
          </button>
          <span className="text-xs font-medium tracking-wide text-white/60 uppercase">{incoming ? "Incoming call" : props.kind === "huddle" ? "Huddle" : people ? "Group call" : props.faces?.theirs || props.faces?.mine ? "Video call" : "Voice call"}</span>
          <span className="size-10" />
        </div>
        {props.recording?.on ? (
          <div className="flex justify-center px-4 pt-2">
            <RecordingMark short={props.recording.can} />
          </div>
        ) : null}
        {props.recording?.error ? <p role="alert" className="px-6 pt-2 text-center text-sm text-amber-300">{props.recording.error}</p> : null}

        {adding && props.add ? (
          <AddPeoplePanel add={props.add} onClose={() => setAdding(false)} />
        ) : people ? (
          <div className="flex min-h-0 flex-1 flex-col items-center gap-5 overflow-y-auto px-6 pt-4 text-center">
            <div className="min-w-0 max-w-full">
              <p className="truncate text-xl font-semibold">{name}</p>
              <p className={cn("mt-1 truncate text-sm tabular-nums", phase === "reconnecting" ? "text-amber-300" : "text-white/60")} aria-live="polite">
                {subtitle && props.kind !== "huddle" ? `${subtitle} · ` : null}
                {status}
              </p>
            </div>
            <PeopleGrid people={people} />
            {props.kind === "huddle" && people.length === 1 ? <p className="text-sm text-white/60">Waiting for others. Anyone in this chat can join.</p> : null}
          </div>
        ) : props.faces?.theirs || props.faces?.mine ? (
          <div className="relative mx-4 mt-3 min-h-0 flex-1 overflow-hidden rounded-2xl bg-black/40">
            {props.faces.theirs ? (
              <Picture stream={props.faces.theirs} label={`${name}'s video`} className="absolute inset-0 size-full" />
            ) : (
              <div className="absolute inset-0 grid place-items-center">
                <span className="grid size-24 place-items-center rounded-full bg-gradient-to-br from-brand to-brand/60 text-3xl font-semibold">{initials(name)}</span>
              </div>
            )}
            <div className="absolute inset-x-0 top-0 bg-gradient-to-b from-black/60 to-transparent px-4 pt-3 pb-6">
              <p className="truncate font-semibold">{name}</p>
              <p className={cn("text-xs tabular-nums", phase === "reconnecting" ? "text-amber-300" : "text-white/80")} aria-live="polite">{status}</p>
            </div>
            {props.faces.mine ? <Picture stream={props.faces.mine} mirror label="Your video" className="absolute right-3 bottom-3 aspect-[3/4] w-24 rounded-xl border border-white/20 shadow-lg" /> : null}
          </div>
        ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <div className="relative">
            {incoming || phase === "outgoing" ? <span className="absolute inset-0 animate-ping rounded-full bg-white/15" /> : null}
            {props.photo ? (
              // eslint-disable-next-line @next/next/no-img-element -- any https address the agency set
              <img src={props.photo} alt="" className="relative size-28 rounded-full object-cover" />
            ) : (
              <span className="relative grid size-28 place-items-center rounded-full bg-gradient-to-br from-brand to-brand/60 text-4xl font-semibold">{initials(name)}</span>
            )}
          </div>
          <div className="min-w-0 max-w-full">
            <p className="truncate text-2xl font-semibold">{name}</p>
            {subtitle ? <p className="mt-1 truncate text-sm text-white/60">{subtitle}</p> : null}
            {props.note ? <p className="mx-auto mt-2 max-w-xs text-sm text-pretty text-white/70" data-call-note>{props.note}</p> : null}
          </div>
          <p className={cn("text-base tabular-nums", phase === "reconnecting" ? "text-amber-300" : "text-white/80")} aria-live="polite">
            {status}
          </p>
        </div>
        )}

        {incoming && replying ? (
          <div className="space-y-2 px-5 pb-6" data-call-replies>
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-white/80">Decline with a message</p>
              <button type="button" onClick={() => setReplying(false)} aria-label="Back to the call" className="grid size-8 place-items-center rounded-full hover:bg-white/10">
                <X className="size-4" />
              </button>
            </div>
            {CALL_QUICK_REPLIES.map((text) => (
              <button key={text} type="button" onClick={() => props.onDeclineWithMessage?.(text)} className="block w-full rounded-xl bg-white/10 px-4 py-3 text-left text-sm hover:bg-white/20">
                {text}
              </button>
            ))}
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (custom.trim()) props.onDeclineWithMessage?.(custom.trim());
              }}
            >
              <input
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                maxLength={500}
                placeholder="Write your own…"
                aria-label="Your message"
                className="h-11 min-w-0 flex-1 rounded-xl bg-white/10 px-4 text-sm text-white placeholder:text-white/40 focus:bg-white/15 focus:outline-none"
              />
              <button type="submit" aria-label="Send and decline" disabled={!custom.trim()} className="grid size-11 place-items-center rounded-xl bg-white/15 disabled:opacity-40">
                <Send className="size-4" />
              </button>
            </form>
          </div>
        ) : incoming ? (
          <div className="px-8 pb-10">
            {props.onDeclineWithMessage ? <div className="mb-8 flex justify-center">
              <button type="button" onClick={() => setReplying(true)} className="inline-flex items-center gap-2 rounded-full bg-white/10 px-4 py-2 text-sm hover:bg-white/20">
                <MessageSquare className="size-4" /> Message
              </button>
            </div> : null}
            <div className="flex items-start justify-between">
              <RoundButton label="Decline" tone="end" big onClick={props.onDecline}>
                <PhoneOff className="size-7" />
              </RoundButton>
              <RoundButton label="Accept" tone="accept" big onClick={props.onAccept}>
                <Phone className="size-7 animate-pulse" />
              </RoundButton>
            </div>
          </div>
        ) : (
          <div className="px-8 pt-3 pb-10">
            {(props.add || props.recording?.can) && !adding ? (
              <div className="mb-6 flex flex-wrap justify-center gap-2">
                {props.add ? (
                  <button type="button" onClick={() => setAdding(true)} data-call-add className="inline-flex items-center gap-2 rounded-full bg-white/10 px-4 py-2 text-sm font-medium hover:bg-white/20">
                    <UserPlus className="size-4" /> {props.add.label}
                  </button>
                ) : null}
                {props.recording?.can ? (
                  <button type="button" onClick={props.recording.onToggle} disabled={props.recording.busy} data-call-record={props.recording.on ? "on" : "off"} className="inline-flex items-center gap-2 rounded-full bg-white/10 px-4 py-2 text-sm font-medium hover:bg-white/20 disabled:opacity-50">
                    {props.recording.on ? <Square className="size-3.5 fill-red-500 text-red-500" /> : <Circle className="size-3.5 fill-red-500 text-red-500" />}
                    {props.recording.on ? "Stop recording" : "Record"}
                  </button>
                ) : null}
              </div>
            ) : null}
            {props.camera?.error ? <p role="alert" className="pb-4 text-center text-sm text-amber-300">{props.camera.error}</p> : null}
            <div className={cn("flex items-start justify-center", props.camera ? "gap-4" : "gap-10")}>
              {onCall ? (
                <RoundButton label={props.muted ? "Unmute" : "Mute"} tone="plain" pressed={props.muted} onClick={props.onToggleMute}>
                  {props.muted ? <MicOff className="size-6" /> : <Mic className="size-6" />}
                </RoundButton>
              ) : null}
              {onCall && props.camera ? (
                <RoundButton label={props.camera.on ? "Stop video" : "Video"} tone="plain" pressed={props.camera.on} disabled={props.camera.busy} onClick={props.camera.onToggle}>
                  {props.camera.on ? <Video className="size-6" /> : <VideoOff className="size-6" />}
                </RoundButton>
              ) : null}
              <RoundButton label={phase === "outgoing" || phase === "preparing" ? "Cancel" : leave} tone="end" big onClick={props.onHangUp}>
                <PhoneOff className="size-7" />
              </RoundButton>
              {onCall && props.speaker !== null ? (
                <RoundButton label="Speaker" tone="plain" pressed={props.speaker} onClick={props.onToggleSpeaker}>
                  {props.speaker ? <Volume2 className="size-6" /> : <VolumeX className="size-6" />}
                </RoundButton>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
