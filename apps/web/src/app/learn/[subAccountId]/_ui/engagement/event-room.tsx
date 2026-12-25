"use client";

import type { RoomMessage } from "@asr/core";
import { CheckCircle2, HelpCircle, MessageCircle, Send } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { roomBeatAction, roomPollAction, roomPostAction } from "./actions";
import { eCard, eInput, eMuted, ePrimary, eSegment, eSegments } from "./styles";

/**
 * The live room of a YouTube Live event (docs/COMMUNITY.md "Event RSVPs and live rooms"): the stream (youtube-nocookie),
 * chat and Q&A refreshed every few seconds while the page is in view, and a heartbeat every 30 seconds that counts
 * attendance (2 minutes while live earns the event_attended points). No paid streaming provider.
 */
export function EventRoom({ sub, eventId, at, embedUrl, initial, live: liveAtStart }: { sub: string; eventId: string; at: string; embedUrl: string | null; initial: RoomMessage[]; live: boolean }) {
  const [messages, setMessages] = useState(initial);
  const [live, setLive] = useState(liveAtStart);
  const [tab, setTab] = useState<"chat" | "question">("chat");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const list = useRef<HTMLOListElement>(null);
  const last = useRef<string | null>(initial.at(-1)?.at ?? null);

  const merge = useCallback((incoming: RoomMessage[]) => {
    if (!incoming.length) return;
    setMessages((m) => {
      const seen = new Set(m.map((x) => x.id));
      const next = [...m, ...incoming.filter((x) => !seen.has(x.id))].slice(-300);
      last.current = next.at(-1)?.at ?? last.current;
      return next;
    });
  }, []);

  const poll = useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    const r = await roomPollAction(sub, eventId, at, last.current).catch(() => null);
    if (!r) return;
    setLive(r.live);
    merge(r.messages);
  }, [sub, eventId, at, merge]);

  useEffect(() => {
    const t = setInterval(poll, live ? 6000 : 15000);
    return () => clearInterval(t);
  }, [poll, live]);

  useEffect(() => {
    const beat = () => document.visibilityState === "visible" && void roomBeatAction(sub, eventId, at);
    beat();
    const t = setInterval(beat, 30_000);
    return () => clearInterval(t);
  }, [sub, eventId, at]);

  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, tab]);

  const send = () =>
    start(async () => {
      setError(null);
      const text = body.trim();
      if (!text) return;
      const r = await roomPostAction(sub, eventId, at, tab, text);
      if ("error" in r) return setError(r.error ?? null);
      setBody("");
      await poll();
    });

  const shown = messages.filter((m) => m.kind === tab);
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]" data-event-room>
      <div className={`${eCard} overflow-hidden`}>
        {embedUrl ? (
          <div className="relative aspect-video w-full bg-black">
            <iframe
              src={embedUrl}
              title="Live stream"
              className="absolute inset-0 size-full"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
            />
          </div>
        ) : (
          <p className={`p-6 text-sm ${eMuted}`}>The stream link isn&apos;t set yet. It shows here as soon as the team adds it.</p>
        )}
        <p className="flex items-center gap-2 px-4 py-3 text-sm">
          {live ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--danger)] px-2.5 py-0.5 text-[13px] font-semibold text-white">
              <span className="size-1.5 rounded-full bg-white motion-safe:animate-pulse" aria-hidden="true" /> Live now
            </span>
          ) : (
            <span className={eMuted}>The room is open. The stream starts at the event&apos;s time.</span>
          )}
        </p>
      </div>
      <section aria-label="Chat and questions" className={`${eCard} flex max-h-[70vh] min-h-[420px] flex-col`}>
        <div className={`${eSegments} m-3 grid grid-cols-2`} role="tablist" aria-label="Room">
          <button type="button" role="tab" aria-selected={tab === "chat"} onClick={() => setTab("chat")} className={eSegment(tab === "chat")}>
            <MessageCircle className="mr-1.5 size-4" aria-hidden="true" /> Chat
          </button>
          <button type="button" role="tab" aria-selected={tab === "question"} onClick={() => setTab("question")} className={eSegment(tab === "question")}>
            <HelpCircle className="mr-1.5 size-4" aria-hidden="true" /> Q&amp;A
          </button>
        </div>
        <ol ref={list} aria-live="polite" className="flex-1 space-y-2 overflow-y-auto px-4 pb-2">
          {shown.length ? (
            shown.map((m) => (
              <li key={m.id} className={`rounded-[var(--radius-control,12px)] px-3 py-2 text-sm ${m.mine ? "bg-[var(--primary-soft)]" : "bg-[var(--surface-alt)]"}`}>
                <p className="text-[13px] font-semibold">
                  {m.name}
                  {m.team ? <span className="ml-1 rounded-full bg-[var(--primary)] px-1.5 text-[13px] text-[var(--primary-fg)]">Team</span> : null}
                  {m.kind === "question" && m.answered ? (
                    <span className="ml-1 inline-flex items-center gap-0.5 text-[var(--success)]">
                      <CheckCircle2 className="size-3" aria-hidden="true" /> Answered
                    </span>
                  ) : null}
                </p>
                <p className="mt-0.5 break-words whitespace-pre-wrap">{m.body}</p>
              </li>
            ))
          ) : (
            <li className={`py-8 text-center text-sm ${eMuted}`}>{tab === "chat" ? "Say hello to everyone in the room." : "Ask the host a question."}</li>
          )}
        </ol>
        <form
          className="border-t border-[var(--border)] p-3"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <label className="sr-only" htmlFor="room-message">
            {tab === "chat" ? "Message" : "Question"}
          </label>
          <div className="flex gap-2">
            <input id="room-message" value={body} maxLength={500} onChange={(e) => setBody(e.target.value)} placeholder={tab === "chat" ? "Write a message" : "Ask a question"} className={eInput} autoComplete="off" />
            <button type="submit" disabled={pending || !body.trim()} className={`${ePrimary} shrink-0 px-3`} aria-label={tab === "chat" ? "Send message" : "Ask question"}>
              <Send className="size-4" aria-hidden="true" />
            </button>
          </div>
          {error ? (
            <p role="alert" className="mt-1.5 text-sm text-[var(--danger)]">
              {error}
            </p>
          ) : null}
        </form>
      </section>
    </div>
  );
}
