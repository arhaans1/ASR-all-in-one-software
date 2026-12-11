"use client";

import type { HostAction } from "@asr/core";
import { formatClock, type Interaction } from "@asr/core/webinar-interactions";
import type { LiveState } from "@asr/core/webinar-live-state";
import { BarChart3, EyeOff, FileText, Highlighter, Loader2, Megaphone, MicOff, Pin, Radio, Send, ShoppingCart, Square, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyText } from "@/components/copy-text";
import { Badge, Button, Card, CardBody, CardHeader, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { ConfirmButton } from "@/components/confirm-button";
import { WrappedPlayer } from "@/components/video/wrapped-player";
import type { ActionState } from "@/lib/actions";
import { zoneTime } from "@/lib/zone-time";

type Message = { id: string; name: string; kind: string; body: string; host: boolean; registrationId: string | null; replyTo: string | null; private: boolean; pinned: boolean; highlighted: boolean; hidden: boolean; createdAt: Date | string };
type ConsoleData = {
  state: LiveState;
  moments: Interaction[];
  messages: Message[];
  viewers: number;
  registered: number;
  votes: { pollId: string; choice: number; n: number }[];
  elapsed: number;
  title: string;
  videoUrl: string | null;
  startsAt: string | null;
  attendees: { id: string; name: string; online: boolean }[];
};
type Result<T> = { ok: true; data: T } | { ok?: false; error: string };

/**
 * Host console for a live webinar: go live / end, what's on screen (offers, polls, handouts,
 * banner), chat with pin / highlight / hide / mute, Q&A with public or private answers, and the
 * live count. Your stream is your YouTube Live; attendees see it in the wrapped player.
 */
type YouTubeStatus = { connected: boolean; channel: string | null; live: { watchUrl: string; studioUrl: string; ingestionAddress: string; rtmpsAddress: string | null; streamKey: string } | null; status: { stream: string; health: string | null } | null } | null;

export function HostConsole({ load, act, copy, youtube, timeZone }: { timeZone?: string | null; load: () => Promise<Result<ConsoleData | null>>; act: (a: HostAction) => Promise<Result<string | null>>; copy: (s: ActionState) => Promise<ActionState>; youtube: () => Promise<Result<YouTubeStatus>> }) {
  const [data, setData] = useState<ConsoleData | null>(null);
  const [pending, start] = useTransition();
  const [tab, setTab] = useState<"chat" | "qa">("chat");
  const [text, setText] = useState("");
  const [answering, setAnswering] = useState<{ id: string; private: boolean } | null>(null);
  const [banner, setBanner] = useState("");
  const [clock, setClock] = useState(0);

  const refresh = useCallback(async () => {
    const res = await load();
    if (res.ok && res.data) setData(res.data);
  }, [load]);
  useEffect(() => {
    void refresh();
    const id = setInterval(() => document.visibilityState === "visible" && void refresh(), 3000);
    return () => clearInterval(id);
  }, [refresh]);
  useEffect(() => {
    const id = setInterval(() => setClock((c) => c + 1), 1000);
    return () => clearInterval(id);
  }, []);

  const run = (a: HostAction, done?: () => void) =>
    start(async () => {
      const res = await act(a);
      if (!res.ok) return void toast.error(res.error);
      if (res.data) toast.warning(res.data, { duration: 12_000 });
      done?.();
      await refresh();
    });

  const end = useRef<HTMLDivElement>(null);
  const chatCount = data?.messages.filter((m) => m.kind === "chat").length ?? 0;
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [chatCount, tab]);

  if (!data) return <p className="flex items-center gap-2 text-sm text-muted"><Loader2 className="size-4 animate-spin" /> Loading the console…</p>;
  const s = data.state;
  const live = s.status === "live";
  const elapsed = live && s.startedAt ? Math.floor((Date.now() - Date.parse(s.startedAt)) / 1000) + 0 * clock : data.elapsed;
  const offers = data.moments.filter((m) => m.type === "offer");
  const polls = data.moments.filter((m): m is Extract<Interaction, { type: "poll" }> => m.type === "poll");
  const handouts = data.moments.filter((m) => m.type === "handout");
  const questions = data.messages.filter((m) => m.kind === "question");
  const answersFor = (id: string) => data.messages.filter((m) => m.kind === "answer" && m.replyTo === id);
  const open = questions.filter((q) => answersFor(q.id).length === 0 && !q.hidden).length;
  const muted = new Set(s.muted);

  return (
    <div className="space-y-4">
      {/* Status bar */}
      <Card>
        <CardBody className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-ink">{data.title}</p>
            <p className="text-sm text-muted">{data.startsAt ? `Scheduled ${zoneTime(data.startsAt, timeZone)}` : "Set the session time in Setup"} · {data.registered} registered</p>
          </div>
          {live ? (
            <span className="inline-flex items-center gap-1.5 rounded bg-danger px-2 py-0.5 text-xs font-bold text-white">
              <span className="size-1.5 animate-pulse rounded-full bg-white" /> LIVE {formatClock(elapsed)}
            </span>
          ) : s.status === "ended" ? (
            <Badge>Ended</Badge>
          ) : (
            <Badge tone="warning">Not live yet</Badge>
          )}
          <span className="inline-flex items-center gap-1 text-sm text-ink" title="In the room now">
            <Users className="size-4 text-muted" /> {data.viewers}
          </span>
          {live ? (
            <ConfirmButton variant="danger" size="md" disabled={pending} title="End the webinar for everyone?" description="The room switches to the replay for everyone watching." confirmLabel="End webinar" onConfirm={() => run({ op: "end" })}>
              <Square /> End webinar
            </ConfirmButton>
          ) : s.status === "idle" ? (
            <Button disabled={pending} onClick={() => run({ op: "start" })}>
              <Radio /> Go live
            </Button>
          ) : (
            <ActionForm action={copy}>
              <SubmitButton variant="secondary">Make an evergreen copy of this session</SubmitButton>
            </ActionForm>
          )}
        </CardBody>
      </Card>
      {s.status === "idle" ? (
        <p className="rounded-lg border border-line bg-surface-muted px-4 py-3 text-sm text-muted">
          Start your stream on YouTube Live first (unlisted is fine; OBS, StreamYard or the YouTube app all work), paste its link in Setup, then press <b>Go live</b>. Attendees wait in the room until you do.
        </p>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
        <div className="space-y-4">
          {data.videoUrl ? (
            <Card className="overflow-hidden">
              <WrappedPlayer url={data.videoUrl} mode="free" isStream={live} title="Your stream" startLabel="Preview your stream" />
            </Card>
          ) : null}

          {/* Chat and Q&A */}
          <Card>
            <div className="flex items-center gap-1 border-b border-line px-3 pt-2">
              {(["chat", "qa"] as const).map((t) => (
                <button key={t} type="button" onClick={() => setTab(t)} className={cn("-mb-px border-b-2 px-3 py-2 text-sm", tab === t ? "border-brand font-medium text-ink" : "border-transparent text-muted")}>
                  {t === "chat" ? `Chat (${chatCount})` : `Q&A (${questions.length})`}
                  {t === "qa" && open ? <span className="ml-1.5 rounded-full bg-danger px-1.5 text-xs font-semibold text-white">{open}</span> : null}
                </button>
              ))}
              <span className="flex-1" />
              <Select value={s.chat} onChange={(e) => run({ op: "chat", mode: e.target.value as LiveState["chat"] })} aria-label="Chat mode" className="mb-1 h-8 w-auto text-xs">
                <option value="on">Chat open to everyone</option>
                <option value="questions">Questions only</option>
                <option value="off">Chat off</option>
              </Select>
            </div>
            <div className="h-[420px] space-y-2 overflow-y-auto p-3 text-sm">
              {(tab === "chat" ? data.messages.filter((m) => m.kind === "chat") : questions).length === 0 ? <p className="p-6 text-center text-muted">{tab === "chat" ? "No messages yet." : "No questions yet."}</p> : null}
              {(tab === "chat" ? data.messages.filter((m) => m.kind === "chat") : questions).map((m) => {
                // Each row's buttons say whose message they act on (screen readers list them out of context).
                const whose = `${m.host ? "your" : `${m.name}'s`} ${tab === "qa" ? "question" : "message"}`;
                return (
                <div key={m.id} className={cn("group rounded-lg px-2 py-1.5", m.highlighted && "bg-warning/10", m.hidden && "opacity-50", m.pinned && "ring-1 ring-brand/40")}>
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs text-muted">
                        <span className={m.host ? "font-semibold text-brand" : "font-medium text-ink"}>{m.name}</span>
                        {m.host ? " (Host)" : ""} · {zoneTime(m.createdAt, timeZone, { hour: "numeric", minute: "2-digit" })}
                        {m.pinned ? " · 📌 pinned" : ""}
                        {m.hidden ? " · hidden" : ""}
                        {m.registrationId && muted.has(m.registrationId) ? " · muted" : ""}
                      </p>
                      <p className="break-words text-ink">{m.body}</p>
                      {tab === "qa"
                        ? answersFor(m.id).map((a) => (
                            <p key={a.id} className="mt-1 border-l-2 border-brand pl-2 text-ink">
                              {a.body} <span className="text-xs text-muted">({a.private ? "private" : "everyone"})</span>
                            </p>
                          ))
                        : null}
                    </div>
                    <div className="flex shrink-0 gap-0.5 opacity-60 group-hover:opacity-100">
                      {tab === "qa" ? (
                        <>
                          <Button size="sm" variant="ghost" aria-label={`Answer ${whose}`} onClick={() => setAnswering({ id: m.id, private: false })}>Answer</Button>
                          <Button size="sm" variant="ghost" aria-label={`Privately answer ${whose}`} onClick={() => setAnswering({ id: m.id, private: true })}>Privately</Button>
                        </>
                      ) : null}
                      <Icon label={`${m.pinned ? "Unpin" : "Pin"} ${whose}`} on={m.pinned} onClick={() => run({ op: "flag", id: m.id, field: "pinned", value: !m.pinned })}><Pin /></Icon>
                      <Icon label={m.highlighted ? `Remove the highlight from ${whose}` : `Highlight ${whose}`} on={m.highlighted} onClick={() => run({ op: "flag", id: m.id, field: "highlighted", value: !m.highlighted })}><Highlighter /></Icon>
                      <Icon label={`${m.hidden ? "Show" : "Hide"} ${whose}`} on={m.hidden} onClick={() => run({ op: "flag", id: m.id, field: "hidden", value: !m.hidden })}><EyeOff /></Icon>
                      {m.registrationId ? (
                        <Icon label={`${muted.has(m.registrationId) ? "Unmute" : "Mute"} ${m.name}`} on={muted.has(m.registrationId)} onClick={() => run({ op: "mute", registrationId: m.registrationId!, muted: !muted.has(m.registrationId!) })}><MicOff /></Icon>
                      ) : null}
                    </div>
                  </div>
                </div>
                );
              })}
              <div ref={end} />
            </div>
            <form
              className="border-t border-line p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!text.trim()) return;
                run({ op: "say", body: text.trim(), replyTo: answering?.id ?? null, private: answering?.private ?? false }, () => {
                  setText("");
                  setAnswering(null);
                });
              }}
            >
              {answering ? (
                <p className="mb-1.5 flex items-center justify-between text-xs text-muted">
                  <span>
                    Answering {answering.private ? "privately" : "for everyone"}: “{data.messages.find((m) => m.id === answering.id)?.body.slice(0, 60)}”
                  </span>
                  <button type="button" className="text-brand hover:underline" onClick={() => setAnswering(null)}>Cancel</button>
                </p>
              ) : null}
              <div className="flex items-end gap-2">
                <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder={answering ? "Type your answer…" : "Message everyone as the host…"} aria-label="Host message" className="min-h-0 flex-1" onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
                <Button type="submit" disabled={pending || !text.trim()}><Send /> Send</Button>
              </div>
            </form>
          </Card>
        </div>

        {/* On screen */}
        <div className="space-y-4">
          <YouTubePanel load={youtube} live={live} />
          <Card>
            <CardHeader title="Banner" description="A line of text above the video." />
            <CardBody className="space-y-2">
              {s.announcement ? <p className="rounded-md bg-brand-soft px-3 py-2 text-sm text-brand">Showing: {s.announcement}</p> : null}
              <div className="flex gap-2">
                <Input value={banner} onChange={(e) => setBanner(e.target.value)} placeholder="e.g. Doors close in 10 minutes!" aria-label="Banner text" />
                <Button size="sm" disabled={!live || pending || !banner.trim()} onClick={() => run({ op: "announce", text: banner }, () => setBanner(""))}><Megaphone /> Show</Button>
              </div>
              {s.announcement ? <Button size="sm" variant="ghost" disabled={pending} onClick={() => run({ op: "announce", text: null })}>Hide banner</Button> : null}
            </CardBody>
          </Card>
          <PushList title="Offers" icon={ShoppingCart} empty="Add offers in the Moments tab." items={offers.map((o) => ({ id: o.id, label: o.type === "offer" ? o.title : "" }))} activeId={s.offerId} live={live} pending={pending} onShow={(id) => run({ op: "offer", id })} onHide={() => run({ op: "offer", id: null })} showLabel="Show" hideLabel="Hide" />
          <Card>
            <CardHeader title="Polls" />
            <CardBody className="space-y-3">
              {polls.length === 0 ? <p className="text-sm text-muted">Add polls in the Moments tab.</p> : null}
              {polls.map((p) => {
                const counts = p.options.map((_, i) => data.votes.find((v) => v.pollId === p.id && v.choice === i)?.n ?? 0);
                const total = counts.reduce((a, b) => a + b, 0);
                const openNow = s.pollId === p.id;
                return (
                  <div key={p.id} className={cn("rounded-lg border p-3", openNow ? "border-brand" : "border-line")}>
                    <div className="flex items-start gap-2">
                      <BarChart3 className="mt-0.5 size-4 text-muted" />
                      <p className="min-w-0 flex-1 text-sm font-medium text-ink">{p.question}</p>
                      {openNow ? <Button size="sm" variant="secondary" disabled={pending} aria-label={`Close the poll "${p.question}"`} onClick={() => run({ op: "poll", id: null })}>Close</Button> : <Button size="sm" disabled={!live || pending} aria-label={`Open the poll "${p.question}"`} onClick={() => run({ op: "poll", id: p.id })}>Open</Button>}
                    </div>
                    <ul className="mt-2 space-y-1 text-xs">
                      {p.options.map((o, i) => (
                        <li key={o} className="flex items-center gap-2">
                          <span className="w-28 truncate text-muted">{o}</span>
                          <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-muted"><span className="block h-full bg-brand" style={{ width: `${total ? (counts[i]! / total) * 100 : 0}%` }} /></span>
                          <span className="w-8 text-right text-ink tabular-nums">{counts[i]}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Handouts" />
            <CardBody className="space-y-2">
              {handouts.length === 0 ? <p className="text-sm text-muted">Add handouts in the Moments tab.</p> : null}
              {handouts.map((h) => (
                <div key={h.id} className="flex items-center gap-2 text-sm">
                  <FileText className="size-4 text-muted" />
                  <span className="min-w-0 flex-1 truncate text-ink">{h.type === "handout" ? h.name : ""}</span>
                  {s.handoutIds.includes(h.id) ? <Badge tone="success">Shared</Badge> : <Button size="sm" disabled={!live || pending} aria-label={`Share "${h.type === "handout" ? h.name : ""}"`} onClick={() => run({ op: "handout", id: h.id })}>Share</Button>}
                </div>
              ))}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title={`People (${data.attendees.filter((a) => a.online).length} in the room)`} />
            <CardBody className="max-h-64 space-y-1 overflow-y-auto text-sm">
              {data.attendees.map((a) => (
                <div key={a.id} className="flex items-center gap-2">
                  <span className={cn("size-2 rounded-full", a.online ? "bg-success" : "bg-line")} />
                  <span className="min-w-0 flex-1 truncate text-ink">{a.name}</span>
                  {muted.has(a.id) ? (
                    <button type="button" aria-label={`Unmute ${a.name}`} className="text-xs text-brand hover:underline" onClick={() => run({ op: "mute", registrationId: a.id, muted: false })}>Unmute</button>
                  ) : null}
                </div>
              ))}
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  );
}

function PushList({ title, icon: I, empty, items, activeId, live, pending, onShow, onHide, showLabel, hideLabel }: { title: string; icon: React.ComponentType<{ className?: string }>; empty: string; items: { id: string; label: string }[]; activeId: string | null; live: boolean; pending: boolean; onShow: (id: string) => void; onHide: () => void; showLabel: string; hideLabel: string }) {
  return (
    <Card>
      <CardHeader title={title} />
      <CardBody className="space-y-2">
        {items.length === 0 ? <p className="text-sm text-muted">{empty}</p> : null}
        {items.map((it) => (
          <div key={it.id} className={cn("flex items-center gap-2 rounded-lg border px-3 py-2 text-sm", activeId === it.id ? "border-brand bg-brand-soft" : "border-line")}>
            <I className="size-4 text-muted" />
            <span className="min-w-0 flex-1 truncate text-ink">{it.label}</span>
            {activeId === it.id ? <Button size="sm" variant="secondary" disabled={pending} aria-label={`${hideLabel} "${it.label}"`} onClick={onHide}>{hideLabel}</Button> : <Button size="sm" disabled={!live || pending} aria-label={`${showLabel} "${it.label}"`} onClick={() => onShow(it.id)}>{showLabel}</Button>}
          </div>
        ))}
      </CardBody>
    </Card>
  );
}

function Icon({ label, on, onClick, children }: { label: string; on?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className={cn("rounded-md p-1.5 hover:bg-surface-muted [&_svg]:size-3.5", on ? "text-brand" : "text-muted")}>
      {children}
    </button>
  );
}

/** Your YouTube stream: is YouTube receiving it, and the RTMP address and key for OBS / StreamYard. */
function YouTubePanel({ load, live }: { load: () => Promise<Result<YouTubeStatus>>; live: boolean }) {
  const [yt, setYt] = useState<YouTubeStatus>(null);
  const [showKey, setShowKey] = useState(false);
  useEffect(() => {
    const get = () => void load().then((r) => r.ok && setYt(r.data));
    get();
    const id = setInterval(get, live ? 15_000 : 30_000);
    return () => clearInterval(id);
  }, [load, live]);
  if (!yt?.live) return null;
  const receiving = yt.status?.stream === "active";
  return (
    <Card>
      <CardHeader title="Your YouTube stream" description={yt.channel ? `On ${yt.channel}` : undefined} />
      <CardBody className="space-y-2 text-sm">
        <p className={cn("flex items-center gap-2 font-medium", receiving ? "text-success" : "text-warning")}>
          <span className={cn("size-2 rounded-full", receiving ? "bg-success" : "bg-warning")} />
          {yt.status ? (receiving ? `YouTube is receiving your stream${yt.status.health ? ` (${yt.status.health})` : ""}` : "Not receiving yet — start streaming from OBS / StreamYard") : "Checking…"}
        </p>
        <div>
          <p className="text-xs text-muted">Server (RTMP)</p>
          <div className="flex items-center gap-1"><code className="min-w-0 flex-1 truncate font-mono text-xs">{yt.live.ingestionAddress}</code><CopyText text={yt.live.ingestionAddress} /></div>
        </div>
        <div>
          <p className="text-xs text-muted">Stream key</p>
          <div className="flex items-center gap-1">
            <code className="min-w-0 flex-1 truncate font-mono text-xs">{showKey ? yt.live.streamKey : "••••-••••-••••-••••"}</code>
            <button type="button" className="text-xs text-brand hover:underline" onClick={() => setShowKey(!showKey)}>{showKey ? "Hide" : "Show"}</button>
            <CopyText text={yt.live.streamKey} />
          </div>
        </div>
        <a href={yt.live.studioUrl} target="_blank" rel="noreferrer" className="inline-block text-brand hover:underline">Open in YouTube Studio</a>
      </CardBody>
    </Card>
  );
}
