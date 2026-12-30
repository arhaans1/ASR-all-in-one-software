"use client";

import { microphoneProblem } from "@asr/core/comm-calls-client";
import { useCallback, useEffect, useReducer, useRef } from "react";
import { nativePlatformOf } from "../native-app-ua";
import { prepareVoiceTyping, transcribeOnDevice, VoiceTypingError } from "./engine";
import type { VoiceLanguage } from "./languages";
import { soundOf, startRecording, type Recording } from "./record";
import { VOICE_IDLE, VOICE_TAKE_MAX_MS, VOICE_TAKE_MIN_MS, voiceReducer, type VoiceState } from "./voice-state";

const NOTHING_HEARD = "Didn't catch any words. Try again, a little closer to the microphone.";
const PROBLEMS = {
  download: "Voice typing couldn't be downloaded. Check your connection, then tap the microphone again.",
  transcribe: "That recording couldn't be written down on this device. Please try again.",
};

/** In the phone app the permission is the phone's, not a website's. */
function whyNoMicrophone(e: unknown): string {
  const name = e instanceof Error ? e.name : null;
  if (name === "NotAllowedError" && nativePlatformOf(navigator.userAgent)) return "The microphone is off for this app. Allow it for ASR CRM in your phone's settings, then try again.";
  return microphoneProblem(name);
}

/** Two boxes can be open (a chat and its thread), but there's one microphone and one worker. */
let inUse: symbol | null = null;

/** Voice typing for one message box: `onText` gets the words of each finished take. */
export function useVoiceTyping({ language, onText }: { language: VoiceLanguage; onText: (text: string) => void }): {
  state: VoiceState;
  start: () => void;
  stop: () => void;
  cancel: () => void;
} {
  const [state, dispatch] = useReducer(voiceReducer, VOICE_IDLE);
  const me = useRef(Symbol("voice typing"));
  // The take under way: its number (as in the state), and how to end it.
  const take = useRef<{ n: number; language: VoiceLanguage; recording: Recording | null; startedAt: number; timer: ReturnType<typeof setInterval> | null; cancelWork: (() => void) | null } | null>(null);
  const count = useRef(0);
  const heard = useRef(onText);
  useEffect(() => {
    heard.current = onText;
  }, [onText]);

  const finish = useCallback(() => {
    if (take.current?.timer) clearInterval(take.current.timer);
    take.current = null;
    if (inUse === me.current) inUse = null;
  }, []);

  const stop = useCallback(async () => {
    const t = take.current;
    if (!t?.recording) return;
    const { recording, n } = t;
    t.recording = null; // a second Stop finds nothing to do
    if (t.timer) clearInterval(t.timer);
    const live = () => take.current === t;
    const fail = (error: string) => {
      if (!live()) return;
      finish();
      dispatch({ type: "failed", take: n, error });
    };
    dispatch({ type: "stop", take: n });
    const ms = Date.now() - t.startedAt;
    try {
      const blob = await recording.stop();
      if (!live()) return;
      if (!blob || ms < VOICE_TAKE_MIN_MS) return fail(NOTHING_HEARD);
      const sound = await soundOf(blob);
      if (!live()) return;
      const work = transcribeOnDevice(sound, t.language, {
        onDownload: (part) => live() && dispatch({ type: "download", take: n, part }),
        onWritten: (part) => live() && dispatch({ type: "written", take: n, part }),
      });
      t.cancelWork = work.cancel;
      const text = await work.text;
      if (!live()) return;
      if (!/[\p{L}\p{N}]/u.test(text)) return fail(NOTHING_HEARD);
      finish();
      dispatch({ type: "done", take: n });
      heard.current(text);
    } catch (e) {
      fail(PROBLEMS[e instanceof VoiceTypingError ? e.reason : "transcribe"]);
    }
  }, [finish]);

  const start = useCallback(async () => {
    if (take.current) return;
    const n = ++count.current;
    dispatch({ type: "tap", take: n });
    if (inUse) return dispatch({ type: "failed", take: n, error: "Finish the other recording first." });
    inUse = me.current;
    const t = { n, language, recording: null as Recording | null, startedAt: 0, timer: null as ReturnType<typeof setInterval> | null, cancelWork: null };
    take.current = t;
    let recording: Recording;
    try {
      recording = await startRecording(() => void stop());
    } catch (e) {
      if (take.current !== t) return;
      finish();
      return dispatch({ type: "failed", take: n, error: whyNoMicrophone(e) });
    }
    // Cancelled while the browser was asking.
    if (take.current !== t) return recording.drop();
    t.recording = recording;
    t.startedAt = Date.now();
    t.timer = setInterval(() => {
      const ms = Date.now() - t.startedAt;
      dispatch({ type: "tick", take: n, ms });
      if (ms >= VOICE_TAKE_MAX_MS) void stop();
    }, 200);
    dispatch({ type: "granted", take: n });
    // Only now, with the microphone allowed: a refusal downloads nothing.
    prepareVoiceTyping(language, { onDownload: (part) => take.current === t && dispatch({ type: "download", take: n, part }) });
  }, [finish, language, stop]);

  const cancel = useCallback(() => {
    const t = take.current;
    if (t) {
      t.recording?.drop();
      t.cancelWork?.();
      finish();
    }
    // Without a take: puts an old problem away.
    dispatch({ type: "cancel" });
  }, [finish]);

  // Leaving the chat drops an unfinished take and frees the microphone.
  useEffect(() => cancel, [cancel]);

  return { state, start: () => void start(), stop: () => void stop(), cancel };
}
