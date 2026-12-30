"use client";

import { Check, ChevronDown, Loader2, Mic, Square, X } from "lucide-react";
import { useEffect, useState, type KeyboardEvent } from "react";
import { cn } from "@/components/ui";
import { DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { DEFAULT_VOICE_LANGUAGE, savedVoiceLanguage, saveVoiceLanguage, VOICE_LANGUAGES, type VoiceLanguage } from "@/lib/voice-typing/languages";
import { voiceTypingProblem } from "@/lib/voice-typing/support";
import { useVoiceTyping } from "@/lib/voice-typing/use-voice-typing";
import { takeTime } from "@/lib/voice-typing/voice-state";

/**
 * Voice typing in a message box (docs/COMM-HUB.md "Voice typing"): the microphone writes what's said into the box, on
 * this device. The parts keep their size in every state, so the composer never moves: the bar lies over the text and the buttons before it,
 * and Stop takes the microphone's place, a little into the language arrow's (hidden meanwhile), clear of the bar.
 */
export function useVoiceTypingBox(person: string, onText: (text: string) => void) {
  const [language, setLanguage] = useState<VoiceLanguage>(DEFAULT_VOICE_LANGUAGE);
  const [unsupported, setUnsupported] = useState<string | null>(null);
  const [told, setTold] = useState(false);
  useEffect(() => {
    setLanguage(savedVoiceLanguage(person));
    setUnsupported(voiceTypingProblem());
  }, [person]);
  const typing = useVoiceTyping({ language, onText });
  const { state, stop, cancel } = typing;
  return {
    ...typing,
    language,
    unsupported,
    /** What to say under the box. */
    problem: state.error ?? (told ? unsupported : null),
    tap() {
      // A tooltip needs a mouse: on a phone the tap says why.
      if (unsupported) return setTold(true);
      if (state.phase === "recording") stop();
      else if (state.phase === "idle") typing.start();
    },
    choose(next: VoiceLanguage) {
      setLanguage(next);
      saveVoiceLanguage(person, next);
    },
    /** Escape cancels; Enter in the box ends the recording instead of sending. */
    onKeyDown(e: KeyboardEvent) {
      if (state.phase === "idle") return;
      const enter = e.key === "Enter" && e.target instanceof HTMLTextAreaElement;
      if (e.key !== "Escape" && !enter) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") cancel();
      else if (state.phase === "recording") stop();
    },
  };
}

export type VoiceTypingBox = ReturnType<typeof useVoiceTypingBox>;

const percent = (part: number) => `${Math.round(part * 100)}%`;

/** Over the message box, up to the microphone, while a take is on: what's happening, and Cancel. */
export function VoiceTypingBar({ voice: { state, language, cancel } }: { voice: VoiceTypingBox }) {
  if (state.phase === "idle") return null;
  const recording = state.phase === "recording";
  const doing =
    state.phase === "asking" ? "Allow the microphone…"
    : recording ? "Listening…"
    : state.download !== null ? `Setting up… ${percent(state.download)}`
    : state.written > 0 ? `Writing… ${percent(state.written)}`
    : "Writing…";
  return (
    <div data-voice-typing={state.phase} className="absolute inset-0 flex items-center gap-2 overflow-hidden rounded-[21px] bg-bubble-other pr-2 pl-1 text-sm text-ink">
      <button type="button" onClick={cancel} aria-label="Cancel voice typing" title="Cancel (Esc)" className="shrink-0 rounded-full p-2 text-muted hover:bg-ink/5 hover:text-ink">
        <X className="size-4" />
      </button>
      {recording ? <span aria-hidden className="size-2.5 shrink-0 animate-pulse rounded-full bg-danger" /> : <Loader2 aria-hidden className="size-4 shrink-0 animate-spin text-brand" />}
      {recording ? <span role="timer" className="shrink-0 font-medium tabular-nums">{takeTime(state.ms)}</span> : null}
      <span role="status" className="min-w-0 flex-1 truncate text-muted">{doing}</span>
      {state.phase === "writing" && state.download !== null ? <span className="hidden shrink-0 text-xs text-subtle lg:inline">Only the first time</span> : null}
      {recording ? <span className="hidden shrink-0 text-xs text-subtle min-[430px]:inline">{VOICE_LANGUAGES[language].label}</span> : null}
      {/* The first download, also while speaking. */}
      {state.download !== null ? (
        <span role="progressbar" aria-label="Setting up voice typing" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(state.download * 100)} className="absolute inset-x-4 bottom-0 h-0.5 bg-brand-soft">
          <span className="block h-full bg-brand transition-[width]" style={{ width: percent(state.download) }} />
        </span>
      ) : null}
    </div>
  );
}

/** The microphone (Stop while recording) and its language menu. */
export function VoiceTypingButton({ voice }: { voice: VoiceTypingBox }) {
  const { state, language, unsupported } = voice;
  const recording = state.phase === "recording";
  const busy = state.phase === "asking" || state.phase === "writing";
  const { label } = VOICE_LANGUAGES[language];
  return (
    <div className="mr-0.5 mb-[3px] flex shrink-0 items-center">
      <button
        type="button"
        onClick={voice.tap}
        // Not `disabled`: that would drop the focus, and with it Escape.
        aria-disabled={busy || unsupported ? true : undefined}
        aria-label={recording ? "Stop and write it down" : "Voice typing"}
        title={unsupported ?? (recording ? "Stop and write it down" : `Voice typing in ${label}. Your voice stays on this device.`)}
        className={cn("grid size-[34px] place-items-center rounded-full", recording ? "translate-x-2 bg-danger text-white hover:opacity-90" : "text-muted hover:bg-ink/5 hover:text-ink", (busy || unsupported) && "opacity-50")}
      >
        {recording ? <Square className="size-4 fill-current" /> : <Mic className="size-5" />}
      </button>
      <DropdownMenu
        className="w-64"
        trigger={
          <button type="button" disabled={state.phase !== "idle" || !!unsupported} aria-label={`Voice typing language: ${label}`} title={`Voice typing language: ${label}`} className={cn("grid h-[34px] w-5 place-items-center rounded-full text-muted hover:bg-ink/5 hover:text-ink disabled:opacity-50", state.phase !== "idle" && "invisible")}>
            <ChevronDown className="size-3.5" />
          </button>
        }
      >
        <DropdownLabel>Voice typing language</DropdownLabel>
        {(Object.keys(VOICE_LANGUAGES) as VoiceLanguage[]).map((k) => (
          <DropdownItem key={k} onSelect={() => voice.choose(k)}>
            <Check className={cn(k !== language && "invisible")} />
            <span className="min-w-0">
              <span className="block">{VOICE_LANGUAGES[k].label}{k === language ? <span className="sr-only"> (chosen)</span> : null}</span>
              <span className="block text-xs text-muted">{VOICE_LANGUAGES[k].hint}</span>
            </span>
          </DropdownItem>
        ))}
        <DropdownSeparator />
        <p className="px-2 py-1.5 text-xs text-muted">
          Written down on this device; your voice is never sent. The first use downloads about 35 MB.{" "}
          <a href="/third-party-notices.txt" target="_blank" rel="noreferrer" className="underline hover:text-ink">Licences</a>
        </p>
      </DropdownMenu>
    </div>
  );
}
