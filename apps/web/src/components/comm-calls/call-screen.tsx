"use client";

import { ChevronDown, MessageSquare, Mic, MicOff, Phone, PhoneOff, Send, Volume2, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/components/ui";

/**
 * The call screen (docs/COMM-HUB.md "Call screen"), like a phone's: full screen on phones, a tall centred panel on
 * bigger screens, with the person's initials, name, the call's state and big round buttons. It can be minimised to a
 * bar at the top (the phone's Back button does the same) and opened again. Only the look lives here; the call itself
 * is the call dock's.
 */

export type CallScreenPhase = "preparing" | "outgoing" | "incoming" | "connecting" | "connected" | "reconnecting";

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

export function CallScreen(props: {
  phase: CallScreenPhase;
  name: string;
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
  onDeclineWithMessage: (text: string) => void;
  onHangUp: () => void;
  onToggleMute: () => void;
  /** Loudspeaker on or off, in the phone app; null where the page can't switch it. */
  speaker: boolean | null;
  onToggleSpeaker: () => void;
}) {
  const { phase, name, subtitle, minimised } = props;
  const [replying, setReplying] = useState(false);
  const [custom, setCustom] = useState("");
  const panel = useRef<HTMLDivElement | null>(null);
  const incoming = phase === "incoming";
  const onCall = phase === "connecting" || phase === "connected" || phase === "reconnecting";

  useEffect(() => {
    if (!incoming) setReplying(false);
  }, [incoming]);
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
          <Phone className={cn("size-4 shrink-0", incoming && "animate-pulse")} />
          <span className="truncate font-medium">{name}</span>
          <span className="shrink-0 text-white/80" aria-live="polite">
            {status}
          </span>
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
          <button type="button" onClick={props.onHangUp} aria-label={phase === "outgoing" || phase === "preparing" ? "Cancel" : "Hang up"} className="grid size-8 place-items-center rounded-full bg-red-500">
            <PhoneOff className="size-4" />
          </button>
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
        aria-label={`Call with ${name}`}
        data-call-dock={phase}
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
          <span className="text-xs font-medium tracking-wide text-white/60 uppercase">{incoming ? "Incoming call" : "Voice call"}</span>
          <span className="size-10" />
        </div>

        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <div className="relative">
            {incoming || phase === "outgoing" ? <span className="absolute inset-0 animate-ping rounded-full bg-white/15" /> : null}
            <span className="relative grid size-28 place-items-center rounded-full bg-gradient-to-br from-brand to-brand/60 text-4xl font-semibold">{initials(name)}</span>
          </div>
          <div className="min-w-0 max-w-full">
            <p className="truncate text-2xl font-semibold">{name}</p>
            {subtitle ? <p className="mt-1 truncate text-sm text-white/60">{subtitle}</p> : null}
          </div>
          <p className={cn("text-base tabular-nums", phase === "reconnecting" ? "text-amber-300" : "text-white/80")} aria-live="polite">
            {status}
          </p>
        </div>

        {incoming && replying ? (
          <div className="space-y-2 px-5 pb-6" data-call-replies>
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-white/80">Decline with a message</p>
              <button type="button" onClick={() => setReplying(false)} aria-label="Back to the call" className="grid size-8 place-items-center rounded-full hover:bg-white/10">
                <X className="size-4" />
              </button>
            </div>
            {CALL_QUICK_REPLIES.map((text) => (
              <button key={text} type="button" onClick={() => props.onDeclineWithMessage(text)} className="block w-full rounded-xl bg-white/10 px-4 py-3 text-left text-sm hover:bg-white/20">
                {text}
              </button>
            ))}
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (custom.trim()) props.onDeclineWithMessage(custom.trim());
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
            <div className="mb-8 flex justify-center">
              <button type="button" onClick={() => setReplying(true)} className="inline-flex items-center gap-2 rounded-full bg-white/10 px-4 py-2 text-sm hover:bg-white/20">
                <MessageSquare className="size-4" /> Message
              </button>
            </div>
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
          <div className="px-8 pb-10">
            <div className="flex items-start justify-center gap-10">
              {onCall ? (
                <RoundButton label={props.muted ? "Unmute" : "Mute"} tone="plain" pressed={props.muted} onClick={props.onToggleMute}>
                  {props.muted ? <MicOff className="size-6" /> : <Mic className="size-6" />}
                </RoundButton>
              ) : null}
              <RoundButton label={phase === "outgoing" || phase === "preparing" ? "Cancel" : "Hang up"} tone="end" big onClick={props.onHangUp}>
                <PhoneOff className="size-7" />
              </RoundButton>
              {onCall && props.speaker !== null ? (
                <RoundButton label="Speaker" tone="plain" pressed={props.speaker} onClick={props.onToggleSpeaker}>
                  <Volume2 className="size-6" />
                </RoundButton>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
