"use client";

import type { WebinarRoom } from "@asr/core";
import { formatClock, momentsAt, simulatedAttendees, spotsLeft, type PollMoment } from "@asr/core/webinar-interactions";
import { liveElapsed } from "@asr/core/webinar-live-state";
import { roomState, type RoomState } from "@asr/core/webinar-schedule";
import { BarChart3, CalendarPlus, Download, FileText, Hand, Maximize, MessageSquare, MessageSquareText, PhoneOff, Send, Smile, Users, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { WrappedPlayer } from "@/components/video/wrapped-player";
import { useLiveFeed } from "@/components/webinar/use-live-feed";
import { useWatchTracker } from "@/components/webinar/use-watch-tracker";
import { chatEnterSends } from "@/lib/chat-enter";

type Panel = "participants" | "chat" | "qa" | "handouts" | null;
type MyMsg = { id: string; text: string; at: number };
type Question = { id: string; body: string; answer: string | null; at_second: number; created_at: string };

const post = (body: object) => fetch("/api/webinars/room", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const track = (token: string, event: "seen" | "offer" | "handout", offset = 0) =>
  fetch("/api/webinars/track", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, event, offset }), keepalive: true }).catch(() => {});

const AVATAR = ["#2D8CFF", "#E5484D", "#30A46C", "#F76B15", "#8E4EC6", "#0091FF", "#D6409F", "#12A594"];
const colorFor = (name: string) => AVATAR[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % AVATAR.length]!;
const initials = (name: string) => name.split(/\s+/).map((p) => p[0]).filter(Boolean).slice(0, 2).join("").toUpperCase() || "?";
const pad = (n: number) => String(Math.floor(n)).padStart(2, "0");

/**
 * The webinar room, laid out like Zoom: dark screen, top bar, the video in the middle, panels on the
 * right (participants, chat, Q&A, handouts) and a control bar at the bottom. Evergreen sessions play
 * scripted chat, offers, polls, handouts and announcements at their second, with a simulated
 * attendee count; attendees' own messages go to the team as questions.
 */
export function Room({ token, room, serverNow }: { token: string; room: WebinarRoom; serverNow: number }) {
  const w = room.webinar;
  const settings = w.room;
  const skew = useMemo(() => serverNow - Date.now(), [serverNow]);
  const [now, setNow] = useState(serverNow);
  const sessionMs = new Date(room.session_at).getTime();
  const duration = w.duration_minutes * 60;
  const isLive = w.kind === "live";
  // Live webinars follow the host (go live / end); evergreen sessions follow the clock.
  const live = useLiveFeed(token, w.live_topic, isLive && w.live_state.status !== "ended", w.live_state);
  const ls = live.state;
  // When the host ends, reload into the replay (with the live session's chat, offers and polls).
  useEffect(() => {
    if (!isLive || w.live_state.status === "ended" || ls.status !== "ended") return;
    const t = setTimeout(() => window.location.reload(), 1500);
    return () => clearTimeout(t);
  }, [isLive, w.live_state.status, ls.status]);
  const state: RoomState = !isLive
    ? roomState({ kind: w.kind, startsAt: null, dailyTimes: [], timezone: w.timezone, durationMinutes: w.duration_minutes, replayHours: w.replay_hours }, new Date(sessionMs), new Date(now))
    : ls.status === "live"
      ? { phase: "live", offsetSeconds: liveElapsed(ls, now) }
      : ls.status === "ended"
        ? w.replay_hours > 0 && now < Date.parse(ls.endedAt ?? new Date(now).toISOString()) + w.replay_hours * 3_600_000
          ? { phase: "replay" }
          : { phase: "ended" }
        : { phase: "waiting", startsInMs: Math.max(0, sessionMs - now) };
  const color = w.branding?.primaryColor && /^#[0-9a-f]{6}$/i.test(w.branding.primaryColor) ? w.branding.primaryColor : "#2D8CFF";
  const me = [room.first_name, room.last_name].filter(Boolean).join(" ") || "You";

  const [panel, setPanel] = useState<Panel>(null);
  const [joined, setJoined] = useState(false);
  const [left, setLeft] = useState(false);
  const [hand, setHand] = useState(false);
  const [reactions, setReactions] = useState<{ id: number; emoji: string; x: number }[]>([]);
  const [showReactions, setShowReactions] = useState(false);
  const [mine, setMine] = useState<MyMsg[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [votes, setVotes] = useState<Record<string, number>>(room.votes ?? {});
  const [results, setResults] = useState<Record<string, Record<string, number>>>({});
  const [closedPolls, setClosedPolls] = useState<Set<string>>(new Set());
  const [closedOffers, setClosedOffers] = useState<Set<string>>(new Set());
  const [seenChat, setSeenChat] = useState(0);
  const replayPos = useRef<{ at: number; pos: number } | null>(null);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() + skew), 1000);
    return () => clearInterval(id);
  }, [skew]);

  const liveSecond = isLive ? liveElapsed(ls, now) : Math.floor((now - sessionMs) / 1000);
  // Where the session is: live time, or the replay video's own position.
  const second = state.phase === "live" ? liveSecond : state.phase === "replay" && replayPos.current ? Math.floor(replayPos.current.pos + (now - replayPos.current.at) / 1000) : 0;
  const liveOffset = useCallback(() => (Date.now() + skew - sessionMs) / 1000, [skew, sessionMs]);
  const markJoined = useCallback(() => setJoined(true), []);

  // Late joiners (after the set minutes, who haven't been in yet) go to the next session.
  const missed = state.phase === "live" && settings.lateJoinMinutes > 0 && liveSecond > settings.lateJoinMinutes * 60 && !room.attended_at && !joined;
  const inSession = (state.phase === "live" || state.phase === "replay") && !missed && !left;

  // Watch time: counted while the video plays and the page is visible, sent about every 30 s and on
  // pause, end, hiding the tab and leaving.
  const secondRef = useRef(second);
  secondRef.current = second;
  const [playing, setPlaying] = useState(false);
  const watchPosition = useCallback(() => secondRef.current, []);
  const watch = useWatchTracker({ token, active: inSession && joined, playing, position: watchPosition });

  // The team's answers to my questions.
  useEffect(() => {
    if (!inSession) return;
    const load = () =>
      fetch(`/api/webinars/room?token=${encodeURIComponent(token)}`)
        .then((r) => r.json())
        .then((b: { questions?: Question[] }) => setQuestions(b.questions ?? []))
        .catch(() => {});
    void load();
    const id = setInterval(load, 20_000);
    return () => clearInterval(id);
  }, [inSession, token]);

  const timeline = momentsAt(inSession && joined && !(isLive && state.phase === "live") ? w.interactions : [], second);
  // Live: what the host is showing now, and the real chat.
  const pick = <T,>(id: string | null, type: string) => (id ? (w.interactions.find((i) => i.id === id && i.type === type) as T | undefined) ?? null : null);
  const moments =
    isLive && state.phase === "live"
      ? {
          chat: [] as typeof timeline.chat,
          offer: joined ? pick<NonNullable<typeof timeline.offer>>(ls.offerId, "offer") : null,
          poll: joined ? pick<NonNullable<typeof timeline.poll>>(ls.pollId, "poll") : null,
          handouts: ls.handoutIds.map((id) => pick<(typeof timeline.handouts)[number]>(id, "handout")).filter((h): h is (typeof timeline.handouts)[number] => Boolean(h)),
          announcement: ls.announcement ? { id: "live-ann", type: "announcement" as const, at: 0, text: ls.announcement } : null,
        }
      : timeline;
  const liveChat = isLive && state.phase === "live";
  const myLiveQuestions = live.messages.filter((m) => m.kind === "question" && m.me);
  const attendees = liveChat ? Math.max(live.viewers, 1) : simulatedAttendees(settings.attendees, second, duration, w.id.charCodeAt(0));
  const poll = moments.poll && !closedPolls.has(moments.poll.id) ? moments.poll : null;
  const offer = moments.offer && !closedOffers.has(moments.offer.id) ? moments.offer : null;
  const polls = w.interactions.filter((i): i is PollMoment => i.type === "poll" && i.at <= second);
  const chatCount = liveChat ? live.messages.filter((m) => m.kind === "chat").length : moments.chat.length + mine.length;
  const newChat = Math.max(0, chatCount - seenChat);
  useEffect(() => {
    if (panel === "chat") setSeenChat(chatCount);
  }, [panel, chatCount]);

  const chatNames = useMemo(() => [...new Set(w.interactions.filter((i) => i.type === "chat" && !i.host).map((i) => (i as { name: string }).name))], [w.interactions]);
  const host = settings.hostName || w.business_name;
  const showCount = (liveChat || settings.attendees.enabled) && state.phase === "live" && joined;

  const react = (emoji: string) => {
    const id = Date.now() + Math.random();
    setReactions((r) => [...r, { id, emoji, x: 10 + Math.random() * 30 }]);
    setTimeout(() => setReactions((r) => r.filter((x) => x.id !== id)), 2700);
    setShowReactions(false);
  };

  const [notice, setNotice] = useState<string | null>(null);
  // False when it wasn't sent (muted, chat closed, too fast): the panel gives the text back and shows why.
  const sendLive = async (text: string, kind: "chat" | "question") => {
    const res = await fetch("/api/webinars/live", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, body: text, kind }) }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { error?: string } | null;
    if (!res?.ok) {
      setNotice(body?.error ?? "Couldn't send. Please try again.");
      return false;
    }
    setNotice(null);
    void live.refresh();
    return true;
  };
  const send = async (text: string) => {
    if (liveChat) return sendLive(text, ls.chat === "on" ? "chat" : "question");
    const msg = { id: String(Date.now()), text, at: second };
    setMine((m) => [...m, msg]);
    const res = await post({ token, action: "ask", body: text, at: second }).catch(() => null);
    if (!res?.ok) setMine((m) => m.filter((x) => x.id !== msg.id));
  };

  const vote = async (p: PollMoment, choice: number) => {
    setVotes((v) => ({ ...v, [p.id]: choice }));
    const res = await post({ token, action: "vote", pollId: p.id, choice }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { counts?: Record<string, number> } | null;
    if (body?.counts) setResults((r) => ({ ...r, [p.id]: body.counts! }));
  };

  const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.())?.catch(() => {});
  const toggle = (p: Panel) => setPanel((cur) => (cur === p ? null : p));
  const [calendarUrl, setCalendarUrl] = useState("#");
  useEffect(() => {
    const f = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
    const u = new URL("https://calendar.google.com/calendar/render");
    u.searchParams.set("action", "TEMPLATE");
    u.searchParams.set("text", w.title);
    u.searchParams.set("dates", `${f(new Date(sessionMs))}/${f(new Date(sessionMs + duration * 1000))}`);
    u.searchParams.set("details", `Join here: ${window.location.href}`);
    setCalendarUrl(u.toString());
  }, [w.title, sessionMs, duration]);

  if (left) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 bg-[#1a1a1a] text-center text-white">
        <p className="text-xl font-semibold">You left the webinar</p>
        {state.phase === "live" || state.phase === "replay" ? (
          <button type="button" onClick={() => setLeft(false)} className="rounded-lg px-5 py-2.5 font-semibold text-white" style={{ backgroundColor: color }}>
            Rejoin
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div data-scrollbar-on-dark="" className="flex h-dvh flex-col overflow-hidden bg-[#1a1a1a] text-white">
      {/* Top bar */}
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-white/5 bg-[#1f1f1f] px-3 text-sm sm:px-4">
        {w.branding?.logoUrl ? <img src={w.branding.logoUrl} alt="" className="h-6 max-w-[100px] object-contain" /> : <span className="font-semibold">{w.business_name}</span>}
        <span className="hidden min-w-0 flex-1 truncate text-center text-white/80 sm:block">{w.title}</span>
        <span className="flex-1 sm:hidden" />
        {state.phase === "live" && !missed ? (
          <span className="inline-flex items-center gap-1.5 rounded bg-[#E02828] px-2 py-0.5 text-xs font-bold tracking-wide">
            <span className="size-1.5 animate-pulse rounded-full bg-white" /> LIVE
          </span>
        ) : state.phase === "replay" ? (
          <span className="rounded bg-white/15 px-2 py-0.5 text-xs font-semibold">REPLAY</span>
        ) : null}
        {state.phase === "live" && !missed ? <span className="font-mono text-xs text-white/70 tabular-nums">{formatClock(liveSecond)}</span> : null}
        {showCount ? (
          <span className="inline-flex items-center gap-1 text-xs text-white/80" title="Attendees">
            <Users className="size-3.5" /> {attendees.toLocaleString("en-IN")}
          </span>
        ) : null}
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Stage */}
        <main className="relative flex min-w-0 flex-1 flex-col items-center justify-center p-2 sm:p-4">
          {moments.announcement ? (
            <div className="animate-slide-up absolute top-3 right-3 left-3 z-20 mx-auto max-w-2xl rounded-lg bg-[#2D8CFF] px-4 py-2 text-center text-sm font-medium shadow-lg">{moments.announcement.text}</div>
          ) : null}

          {state.phase === "waiting" ? (
            <div className="flex w-full max-w-xl flex-col items-center gap-4 rounded-xl bg-[#242424] p-8 text-center">
              <div className="flex size-16 items-center justify-center rounded-full text-xl font-bold" style={{ backgroundColor: colorFor(host) }}>
                {initials(host)}
              </div>
              <p className="text-lg font-semibold">{isLive && state.startsInMs === 0 ? "The host will start the webinar shortly" : "Please wait, the webinar will begin soon"}</p>
              <p className="text-sm text-white/60">
                {w.title} · Host: {host}
              </p>
              <p className="font-mono text-4xl font-bold tabular-nums sm:text-5xl">
                {state.startsInMs >= 86_400_000 ? `${Math.floor(state.startsInMs / 86_400_000)}d ` : ""}
                {pad((state.startsInMs / 3_600_000) % 24)}:{pad((state.startsInMs / 60_000) % 60)}:{pad((state.startsInMs / 1000) % 60)}
              </p>
              <p className="text-sm text-white/60" suppressHydrationWarning>
                {new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(sessionMs))}
              </p>
              <a href={calendarUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-lg bg-white/10 px-4 py-2 text-sm hover:bg-white/15">
                <CalendarPlus className="size-4" /> Add to Google Calendar
              </a>
              <p className="text-xs text-white/40">Keep this page open. It starts by itself.</p>
            </div>
          ) : missed || state.phase === "ended" ? (
            <div className="flex max-w-md flex-col items-center gap-3 rounded-xl bg-[#242424] p-8 text-center">
              <p className="text-lg font-semibold">{missed ? "This session has already started" : "This webinar has ended"}</p>
              <p className="text-sm text-white/60">{missed ? "You just missed the start. Grab a seat in the next session — it's the same webinar from the beginning." : "Sorry, the replay is no longer available."}</p>
              <a href={`/w/${w.id}`} className="rounded-lg px-5 py-2.5 font-semibold text-white" style={{ backgroundColor: color }}>
                Join the next session
              </a>
            </div>
          ) : w.video_url ? (
            <div className="relative w-full max-w-[min(100%,calc((100dvh-8rem)*16/9))]">
              <div className="overflow-hidden rounded-lg bg-black shadow-2xl">
                <WrappedPlayer
                  url={w.video_url}
                  mode={state.phase === "live" ? "live" : "free"}
                  liveOffset={w.kind === "evergreen" && state.phase === "live" ? liveOffset : undefined}
                  isStream={isLive && state.phase === "live"}
                  title={w.title}
                  startLabel={state.phase === "live" ? "Join the webinar" : "Watch the replay"}
                  onStart={markJoined}
                  onPlayingChange={setPlaying}
                  onEnded={watch.ended}
                  onProgress={(pos) => {
                    replayPos.current = { at: Date.now() + skew, pos };
                  }}
                />
              </div>
              <div className="pointer-events-none absolute right-4 bottom-4 h-72 w-24">
                {reactions.map((r) => (
                  <span key={r.id} className="animate-float-up absolute bottom-0 text-3xl" style={{ right: `${r.x}px` }}>
                    {r.emoji}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <p className="text-white/60">The session link isn't set yet.</p>
          )}

          {/* Offer */}
          {offer && inSession ? (
            <div className="animate-slide-up absolute right-3 bottom-3 left-3 z-30 mx-auto flex max-w-2xl items-center gap-4 rounded-xl bg-white p-3 text-[#111] shadow-2xl sm:p-4">
              {offer.image ? <img src={offer.image} alt="" className="hidden size-20 shrink-0 rounded-lg object-cover sm:block" /> : null}
              <div className="min-w-0 flex-1">
                <p className="font-bold">{offer.title}</p>
                {offer.description ? <p className="line-clamp-2 text-sm text-black/60">{offer.description}</p> : null}
                <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs font-semibold text-[#E02828]">
                  {offer.countdownMinutes ? <span>Offer ends in {formatClock(Math.max(0, offer.at + offer.countdownMinutes * 60 - second))}</span> : null}
                  {spotsLeft(offer, second) ? <span>Only {spotsLeft(offer, second)} spots left</span> : null}
                </p>
              </div>
              <a href={offer.url} target="_blank" rel="noopener noreferrer" onClick={() => void track(token, "offer")} className="shrink-0 rounded-lg px-4 py-2.5 text-sm font-bold text-white shadow sm:px-5 sm:text-base" style={{ backgroundColor: color }}>
                {offer.buttonLabel}
              </a>
              <button type="button" aria-label="Hide offer" onClick={() => setClosedOffers((s) => new Set(s).add(offer.id))} className="absolute -top-2 -right-2 rounded-full bg-black/70 p-1 text-white">
                <X className="size-3.5" />
              </button>
            </div>
          ) : null}

          {/* Poll */}
          {poll && inSession ? (
            <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/50 p-4">
              <div role="dialog" aria-label="Poll" className="animate-slide-up w-full max-w-sm rounded-xl bg-[#2a2a2a] p-5 shadow-2xl">
                <div className="mb-3 flex items-center justify-between">
                  <p className="text-xs font-semibold tracking-wide text-white/60 uppercase">Poll</p>
                  <button type="button" aria-label="Close poll" onClick={() => setClosedPolls((s) => new Set(s).add(poll.id))} className="rounded p-1 text-white/60 hover:bg-white/10">
                    <X className="size-4" />
                  </button>
                </div>
                <p className="mb-4 font-semibold">{poll.question}</p>
                <PollOptions poll={poll} choice={votes[poll.id]} counts={results[poll.id]} onVote={(c) => void vote(poll, c)} />
              </div>
            </div>
          ) : null}
        </main>

        {/* Side panel */}
        {panel ? (
          <aside className="fixed inset-0 z-50 flex flex-col bg-[#1f1f1f] sm:static sm:z-auto sm:w-[340px] sm:shrink-0 sm:border-l sm:border-white/5">
            <div className="flex h-11 shrink-0 items-center justify-between border-b border-white/5 px-4">
              <p className="text-sm font-semibold">{{ participants: `Participants (${showCount ? attendees : chatNames.length + 2})`, chat: "Chat", qa: "Q&A", handouts: "Handouts" }[panel]}</p>
              <button type="button" aria-label="Close panel" onClick={() => setPanel(null)} className="rounded p-1 text-white/60 hover:bg-white/10">
                <X className="size-4" />
              </button>
            </div>
            {panel === "participants" ? (
              <div className="flex-1 overflow-y-auto p-2 text-sm">
                <p className="px-2 pt-2 pb-1 text-xs text-white/50">Panelists (1)</p>
                <Person name={host} note="Host" />
                <p className="px-2 pt-3 pb-1 text-xs text-white/50">Attendees ({showCount ? attendees - 1 : chatNames.length + 1})</p>
                <Person name={me} note="Me" hand={hand} />
                {chatNames.slice(0, 60).map((n) => (
                  <Person key={n} name={n} />
                ))}
              </div>
            ) : panel === "chat" ? (
              <ChatPanel
                enabled={liveChat ? ls.chat !== "off" : settings.chat !== "off"}
                notice={notice}
                pinned={liveChat ? live.messages.filter((m) => m.pinned && !m.hidden).map((m) => ({ id: m.id, name: m.name, text: m.body })) : []}
                lines={liveChat ? live.messages
                  .filter((m) => !m.hidden && (m.kind === "chat" || (m.kind === "answer" && !m.private) || m.me || (m.kind === "answer" && myLiveQuestions.some((q) => q.id === m.reply_to))))
                  .map((m) => ({ id: m.id, name: m.name, text: m.kind === "answer" ? `@${(live.messages.find((q) => q.id === m.reply_to)?.name ?? "")}: ${m.body}` : m.kind === "question" ? `(question) ${m.body}` : m.body, at: 0, host: m.host, me: m.me, highlighted: m.highlighted, to: m.private ? "Me (privately)" : undefined }))
                  : [
                  ...moments.chat.map((c) => ({ id: c.id, name: c.name, text: c.text, at: c.at, host: Boolean(c.host), me: false })),
                  ...mine.map((m) => ({ id: m.id, name: me, text: m.text, at: m.at, host: false, me: true })),
                  ...questions.filter((q) => q.answer).map((q) => ({ id: `a-${q.id}`, name: host, text: `@${me}: ${q.answer}`, at: q.at_second + 1, host: true, me: false })),
                ].sort((a, b) => a.at - b.at)}
                onSend={send}
                note={liveChat ? (ls.chat === "on" ? "Everyone in the webinar sees your messages." : "Chat is closed; your messages go to the host as questions.") : settings.chat === "questions" ? "Your messages go privately to the host." : "Messages you send are seen by the host."}
              />
            ) : panel === "qa" ? (
              <QaPanel
                questions={liveChat ? myLiveQuestions.map((q) => ({ id: q.id, body: q.body, answer: live.messages.filter((a) => a.kind === "answer" && a.reply_to === q.id).map((a) => a.body).join("\n") || null, at_second: 0, created_at: q.created_at })) : questions}
                pending={liveChat ? [] : mine.filter((m) => !questions.some((q) => q.body === m.text))}
                onAsk={liveChat ? (t) => sendLive(t, "question") : send}
                notice={liveChat ? notice : null}
              />
            ) : (
              <div className="flex-1 space-y-2 overflow-y-auto p-3">
                {moments.handouts.length === 0 ? <p className="p-4 text-center text-sm text-white/50">Handouts will appear here during the webinar.</p> : null}
                {moments.handouts.map((h) => (
                  <a key={h.id} href={h.url} target="_blank" rel="noopener noreferrer" onClick={() => void track(token, "handout")} className="flex items-center gap-3 rounded-lg bg-white/5 p-3 text-sm hover:bg-white/10">
                    <FileText className="size-5 text-[#2D8CFF]" />
                    <span className="min-w-0 flex-1 truncate">{h.name}</span>
                    <Download className="size-4 text-white/60" />
                  </a>
                ))}
              </div>
            )}
          </aside>
        ) : null}
      </div>

      {/* Control bar */}
      <footer className="relative flex h-16 shrink-0 items-center justify-between gap-1 bg-[#1a1a1a] px-2 sm:px-4">
        <div className="flex items-center gap-0.5 sm:gap-1">
          <Control icon={Users} label="Participants" active={panel === "participants"} onClick={() => toggle("participants")} />
          {(liveChat ? ls.chat !== "off" : settings.chat !== "off") ? <Control icon={MessageSquare} label="Chat" active={panel === "chat"} onClick={() => toggle("chat")} badge={panel !== "chat" && newChat ? newChat : undefined} /> : null}
          <Control icon={MessageSquareText} label="Q&A" active={panel === "qa"} onClick={() => toggle("qa")} badge={(liveChat ? live.messages.filter((a) => a.kind === "answer" && myLiveQuestions.some((q) => q.id === a.reply_to)).length : questions.filter((q) => q.answer).length) || undefined} />
          {polls.length ? <Control icon={BarChart3} label="Polls" onClick={() => setClosedPolls(new Set())} /> : null}
          <Control icon={FileText} label="Handouts" active={panel === "handouts"} onClick={() => toggle("handouts")} badge={moments.handouts.length || undefined} />
        </div>
        <div className="flex items-center gap-0.5 sm:gap-1">
          <Control icon={Hand} label={hand ? "Lower hand" : "Raise hand"} active={hand} onClick={() => setHand(!hand)} />
          {settings.reactions ? (
            <div className="relative">
              <Control icon={Smile} label="Reactions" active={showReactions} onClick={() => setShowReactions(!showReactions)} />
              {showReactions ? (
                <div className="absolute bottom-14 left-1/2 flex -translate-x-1/2 gap-1 rounded-xl bg-[#2a2a2a] p-2 shadow-xl">
                  {["👏", "👍", "❤️", "😂", "😮", "🎉"].map((e) => (
                    <button key={e} type="button" onClick={() => react(e)} className="rounded-lg p-1.5 text-2xl hover:bg-white/10">
                      {e}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
          <Control icon={Maximize} label="Full screen" onClick={() => void fullscreen()} className="hidden sm:flex" />
          <button type="button" onClick={() => setLeft(true)} className="ml-1 inline-flex items-center gap-1.5 rounded-lg bg-[#E02828] px-3 py-2 text-sm font-semibold hover:bg-[#c41f1f]">
            <PhoneOff className="size-4" /> <span className="hidden sm:inline">Leave</span>
          </button>
        </div>
      </footer>
    </div>
  );
}

function Control({ icon: Icon, label, onClick, active, badge, className }: { icon: React.ComponentType<{ className?: string }>; label: string; onClick: () => void; active?: boolean; badge?: number; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={label}
      className={`relative flex min-w-11 flex-col items-center gap-0.5 rounded-lg px-1.5 py-1 text-[11px] hover:bg-white/10 sm:min-w-16 sm:px-2 ${active ? "text-[#2D8CFF]" : "text-white/85"} ${className ?? ""}`}
    >
      <Icon className="size-5" />
      <span className="hidden sm:block">{label}</span>
      {badge ? <span className="absolute top-0 right-1 min-w-4 rounded-full bg-[#E02828] px-1 text-[10px] leading-4 font-bold text-white">{badge > 99 ? "99+" : badge}</span> : null}
    </button>
  );
}

function Person({ name, note, hand }: { name: string; note?: string; hand?: boolean }) {
  return (
    <div className="flex items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-white/5">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md text-[11px] font-bold" style={{ backgroundColor: colorFor(name) }}>
        {initials(name)}
      </span>
      <span className="min-w-0 flex-1 truncate">
        {name}
        {note ? <span className="text-white/50"> ({note})</span> : null}
      </span>
      {hand ? <Hand className="size-4 text-[#F5B400]" /> : null}
    </div>
  );
}

function ChatPanel({ lines, onSend, enabled, note, notice, pinned = [] }: { lines: { id: string; name: string; text: string; at: number; host: boolean; me: boolean; highlighted?: boolean; to?: string }[]; onSend: (t: string) => Promise<boolean | void>; enabled: boolean; note: string; notice?: string | null; pinned?: { id: string; name: string; text: string }[] }) {
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [lines.length]);
  return (
    <>
      {pinned.map((p) => (
        <div key={p.id} className="border-b border-white/5 bg-[#2D8CFF]/15 px-3 py-2 text-sm">
          <p className="text-[11px] font-semibold tracking-wide text-[#6fb1ff] uppercase">📌 Pinned · {p.name}</p>
          <p className="text-white/90">{p.text}</p>
        </div>
      ))}
      <div className="flex-1 space-y-3 overflow-y-auto p-3 text-sm">
        {lines.length === 0 ? <p className="p-4 text-center text-white/50">No messages yet.</p> : null}
        {lines.map((l) => (
          <div key={l.id} className={`flex gap-2 ${l.highlighted ? "-mx-1 rounded-md bg-[#F5B400]/15 px-1 py-1" : ""}`}>
            <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded text-[10px] font-bold" style={{ backgroundColor: colorFor(l.name) }}>
              {initials(l.name)}
            </span>
            <div className="min-w-0">
              <p className="text-xs text-white/50">
                <span className={l.host ? "font-semibold text-[#2D8CFF]" : "text-white/70"}>{l.me ? "Me" : l.name}</span>
                {l.host ? " (Host)" : ""} to {l.to ?? "Everyone"}
              </p>
              <p className="break-words text-white/90">{l.text}</p>
            </div>
          </div>
        ))}
        <div ref={end} />
      </div>
      {enabled ? (
        <form
          className="border-t border-white/5 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            const t = text.trim();
            setText("");
            void onSend(t).then((sent) => sent === false && setText((cur) => cur || t));
          }}
        >
          {notice ? <p className="mb-1.5 text-xs text-[#ff8a8a]">{notice}</p> : null}
          <p className="mb-1.5 text-xs text-white/50">To: Everyone · {note}</p>
          <div className="flex items-end gap-2 rounded-lg bg-[#2a2a2a] p-2">
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={2}
              maxLength={1000}
              placeholder="Type message here…"
              aria-label="Message"
              className="min-h-0 flex-1 resize-none bg-transparent text-sm outline-none placeholder:text-white/40"
              enterKeyHint="enter"
              onKeyDown={(e) => {
                if (chatEnterSends(e)) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <button type="submit" aria-label="Send" className="rounded p-1.5 text-[#2D8CFF] hover:bg-white/10 disabled:opacity-40" disabled={!text.trim()}>
              <Send className="size-4" />
            </button>
          </div>
        </form>
      ) : null}
    </>
  );
}

function QaPanel({ questions, pending, onAsk, notice }: { questions: Question[]; pending: MyMsg[]; onAsk: (t: string) => Promise<boolean | void>; notice?: string | null }) {
  const [text, setText] = useState("");
  return (
    <>
      <div className="flex-1 space-y-3 overflow-y-auto p-3 text-sm">
        {questions.length === 0 && pending.length === 0 ? <p className="p-4 text-center text-white/50">Ask the host anything. Answers show up here.</p> : null}
        {questions.map((q) => (
          <div key={q.id} className="rounded-lg bg-white/5 p-3">
            <p className="text-white/90">{q.body}</p>
            {q.answer ? <p className="mt-2 border-l-2 border-[#2D8CFF] pl-2 text-white/80">{q.answer}</p> : <p className="mt-1 text-xs text-white/40">Waiting for an answer…</p>}
          </div>
        ))}
        {pending.map((m) => (
          <div key={m.id} className="rounded-lg bg-white/5 p-3 opacity-70">
            <p>{m.text}</p>
            <p className="mt-1 text-xs text-white/40">Sent</p>
          </div>
        ))}
      </div>
      <form
        className="border-t border-white/5 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          const t = text.trim();
          setText("");
          void onAsk(t).then((sent) => sent === false && setText((cur) => cur || t));
        }}
      >
        {notice ? <p className="mb-1.5 text-xs text-[#ff8a8a]">{notice}</p> : null}
        <div className="flex items-end gap-2 rounded-lg bg-[#2a2a2a] p-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={1000} placeholder="Type your question…" aria-label="Question" className="min-h-0 flex-1 resize-none bg-transparent text-sm outline-none placeholder:text-white/40" />
          <button type="submit" className="rounded bg-[#2D8CFF] px-3 py-1.5 text-xs font-semibold disabled:opacity-40" disabled={!text.trim()}>
            Ask
          </button>
        </div>
      </form>
    </>
  );
}

function PollOptions({ poll, choice, counts, onVote }: { poll: PollMoment; choice: number | undefined; counts?: Record<string, number>; onVote: (c: number) => void }) {
  const voted = choice !== undefined;
  const total = counts ? Object.values(counts).reduce((s, n) => s + n, 0) : 0;
  return (
    <div className="space-y-2">
      {poll.options.map((o, i) => {
        const pct = total ? Math.round(((counts?.[String(i)] ?? 0) / total) * 100) : 0;
        return voted ? (
          <div key={o} className="relative overflow-hidden rounded-lg bg-white/5 px-3 py-2 text-sm">
            {poll.showResults && counts ? <div className="absolute inset-y-0 left-0 bg-[#2D8CFF]/30" style={{ width: `${pct}%` }} /> : null}
            <span className="relative flex justify-between gap-2">
              <span>
                {choice === i ? "✓ " : ""}
                {o}
              </span>
              {poll.showResults && counts ? <span className="text-white/70">{pct}%</span> : null}
            </span>
          </div>
        ) : (
          <button key={o} type="button" onClick={() => onVote(i)} className="block w-full rounded-lg border border-white/15 px-3 py-2 text-left text-sm hover:border-[#2D8CFF] hover:bg-white/5">
            {o}
          </button>
        );
      })}
      {voted ? <p className="pt-1 text-center text-xs text-white/50">Thanks for answering!</p> : null}
    </div>
  );
}
