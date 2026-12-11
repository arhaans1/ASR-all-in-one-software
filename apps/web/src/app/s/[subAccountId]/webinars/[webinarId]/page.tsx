import { canManage, formatWatchTime, getWebinarWithAnalytics, listQuestions, listRegistrations, parseReminderSettings, parseRoomSettings, webinarMoments, webinarWatchReport, youtubeConnection } from "@asr/core";
import { cleanSchedule } from "@asr/core/webinar-schedule";
import { formatClock } from "@asr/core/webinar-interactions";
import { ArrowLeft, BarChart3, ExternalLink, Users } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { DailyBars, RankedBars, StatTile } from "@/components/charts";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyLink } from "@/components/copy-link";
import { Badge, buttonClass, Card, CardBody, CardHeader, EmptyState, PageHeader, Textarea, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { answerQuestionAction, deleteWebinarAction, saveWebinarAction } from "../actions";
import { WebinarEditor, type EditorWebinar } from "./editor";
import { YouTubeCard } from "./youtube-card";

export const metadata = { title: "Webinar" };
// Times on this page are in the webinar's own time zone, the one its sessions are set in.
const TIME: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };
const TABS = [
  { key: "setup", label: "Setup" },
  { key: "moments", label: "Moments" },
  { key: "questions", label: "Questions" },
  { key: "analytics", label: "Analytics" },
  { key: "registrants", label: "Registrants" },
] as const;

function localValue(d: Date | null, tz: string) {
  if (!d) return "";
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

export default async function WebinarPage({ params, searchParams }: { params: Promise<{ subAccountId: string; webinarId: string }>; searchParams: Promise<{ tab?: string; youtube?: string }> }) {
  const { subAccountId, webinarId } = await params;
  const sp = await searchParams;
  const wantedTab = sp.tab;
  const tab = TABS.find((t) => t.key === wantedTab)?.key ?? "setup";
  const validId = /^[0-9a-f-]{36}$/i.test(webinarId);
  // Read-only, under row-level security: starts while the access check runs, and the tab's own list loads side by side.
  const data = startLoading(
    validId
      ? Promise.all([
          asUser((tx) => getWebinarWithAnalytics(tx, subAccountId, webinarId)),
          tab === "registrants" ? asUser((tx) => listRegistrations(tx, webinarId)) : Promise.resolve([]),
          tab === "questions" ? asUser((tx) => listQuestions(tx, webinarId)) : Promise.resolve([]),
          tab === "analytics" ? asUser((tx) => webinarWatchReport(tx, subAccountId, webinarId)) : Promise.resolve(null),
        ])
      : Promise.resolve(null),
  );
  // The YouTube card (live webinars, Setup tab, admins): its connection loads alongside, and is used only where the card shows.
  const youtube = startLoading(validId && tab === "setup" ? asUser((tx) => youtubeConnection(tx, subAccountId)) : Promise.resolve(null));
  const ctx = await requireModule(subAccountId, "webinars");
  if (!validId) notFound();
  const [loaded, regs, questions, watch] = (await data())!;
  if (!loaded) notFound();
  const { webinar: w, analytics: a } = loaded;
  const manager = canManage(ctx.level);
  const origin = await requestOrigin();
  const url = `${origin}/w/${w.id}`;
  const base = `/s/${subAccountId}/webinars/${w.id}`;
  const initial: EditorWebinar = {
    title: w.title,
    description: w.description ?? "",
    kind: w.kind === "live" ? "live" : "evergreen",
    status: w.status === "published" ? "published" : "draft",
    videoUrl: w.videoUrl ?? "",
    joinUrl: w.joinUrl ?? "",
    durationMinutes: w.durationMinutes,
    timezone: w.timezone,
    startsAtLocal: localValue(w.startsAt, w.timezone),
    dailyTimes: w.dailyTimes,
    schedule: cleanSchedule(w.schedule) as EditorWebinar["schedule"],
    room: parseRoomSettings(w.room),
    interactions: webinarMoments(w),
    replayHours: w.replayHours,
    tags: w.tags,
    pitchAtSeconds: w.pitchAtSeconds,
    hasPassword: Boolean(w.passwordHash),
    reminders: parseReminderSettings(w.reminders),
  };

  return (
    <>
      <Link href={`/s/${subAccountId}/webinars`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Webinars
      </Link>
      <PageHeader
        title={w.title}
        description={`${w.kind === "live" ? "Live" : "Evergreen"} · ${a.registrations} registered · ${a.attended} attended${a.showRate !== null ? ` (${a.showRate}%)` : ""} · ${a.offerClicks} offer clicks`}
        actions={
          <>
            {w.status === "published" ? <Badge tone="success">Registration open</Badge> : <Badge>Draft</Badge>}
            {w.kind === "live" ? (
              <Link href={`${base}/live`} className={buttonClass("primary", "sm")}>
                Open host console
              </Link>
            ) : null}
            <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-brand hover:underline">
              Registration page <ExternalLink className="size-3.5" />
            </a>
          </>
        }
      />
      <nav aria-label="Webinar sections" className="mb-6 flex gap-1 overflow-x-auto border-b border-line">
        {TABS.map((t) => (
          <Link key={t.key} href={`${base}?tab=${t.key}`} aria-current={tab === t.key ? "page" : undefined} className={cn("-mb-px border-b-2 px-3 py-2 text-sm whitespace-nowrap", tab === t.key ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink")}>
            {t.label}
            {t.key === "questions" && a.openQuestions ? <span className="ml-1.5 rounded-full bg-danger px-1.5 text-xs font-semibold text-white">{a.openQuestions}</span> : null}
          </Link>
        ))}
      </nav>

      {tab === "setup" || tab === "moments" ? (
        manager ? (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,300px)]">
            <WebinarEditor initial={initial} joinLink={`${origin}/w/join/${w.id}`} tab={tab} onSave={saveWebinarAction.bind(null, subAccountId, w.id)} />
            <div className="space-y-6">
              {w.kind === "live" && tab === "setup" ? <YouTubeCard conn={await youtube()} subAccountId={subAccountId} webinar={w} notice={sp.youtube} /> : null}
              <Card>
                <CardHeader title="Registration page" description="Share it, use it in ads, or link a page's button to it." />
                <CardBody className="space-y-2 text-sm">
                  <CopyLink url={url} qrName={w.title} />
                  <p className="text-xs text-muted">Registrants get emails from your connected email account: confirmation, 24 hours, 1 hour and 15 minutes before, "we're live", and a replay email (worded for attended or missed).</p>
                </CardBody>
              </Card>
              {tab === "setup" ? (
                <Card>
                  <CardHeader title="Delete webinar" description="Removes it with its registrations, questions and watch time. This can't be undone." />
                  <CardBody>
                    <ConfirmDialog
                      trigger="Delete webinar"
                      triggerVariant="danger"
                      title={`Delete “${w.title}”?`}
                      description="Its registration page stops working, and its registrations, questions and watch time are removed for good. This can't be undone."
                      action={deleteWebinarAction.bind(null, subAccountId, w.id)}
                      confirmLabel="Delete for good"
                    />
                  </CardBody>
                </Card>
              ) : null}
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted">Only admins can change webinar settings.</p>
        )
      ) : tab === "questions" ? (
        questions.length === 0 ? (
          <EmptyState title="No questions yet">Questions and chat messages attendees send from the room show up here. Your answer appears in their room.</EmptyState>
        ) : (
          <div className="space-y-3">
            {questions.map((q) => (
              <Card key={q.id} className={q.hidden ? "opacity-60" : undefined}>
                <CardBody className="space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-sm">
                      <span className="font-medium text-ink">{q.name}</span>
                      <span className="text-muted">
                        {" "}
                        · {zoneTime(q.sessionAt, w.timezone, TIME)} session · at {formatClock(q.atSecond)}
                      </span>
                    </p>
                    {q.answer ? <Badge tone="success">Answered</Badge> : q.hidden ? <Badge>Hidden</Badge> : <Badge tone="warning">Waiting</Badge>}
                  </div>
                  <p className="text-ink">{q.body}</p>
                  <ActionForm action={answerQuestionAction.bind(null, subAccountId, w.id, q.id)} className="space-y-2">
                    <Textarea name="answer" rows={2} defaultValue={q.answer ?? ""} placeholder="Type your answer…" aria-label="Answer" />
                    <div className="flex gap-2">
                      <SubmitButton size="sm">{q.answer ? "Update answer" : "Answer"}</SubmitButton>
                    </div>
                  </ActionForm>
                  <ActionForm action={answerQuestionAction.bind(null, subAccountId, w.id, q.id)}>
                    <input type="hidden" name="hide" value={q.hidden ? "0" : "1"} />
                    <SubmitButton size="sm" variant="ghost">
                      {q.hidden ? "Show" : "Hide"}
                    </SubmitButton>
                  </ActionForm>
                </CardBody>
              </Card>
            ))}
          </div>
        )
      ) : tab === "analytics" ? (
        a.registrations === 0 ? (
          <EmptyState icon={BarChart3} title="No numbers yet">
            Registrations, show-up rate, watch time and offer clicks appear here once people register and attend.
          </EmptyState>
        ) : (
          <div className="space-y-6">
            <div className="flex flex-wrap justify-end gap-2">
              <a href={`${base}/export?kind=watch`} className={buttonClass("secondary", "sm")}>Download watch time (CSV)</a>
              <a href={`${base}/export`} className={buttonClass("secondary", "sm")}>Download registrants (CSV)</a>
            </div>
            <div className="grid gap-6 lg:grid-cols-2">
              <Card>
                <CardHeader title="Funnel" description="Past sessions: from registering to clicking the offer." />
                <CardBody>
                  <RankedBars rows={a.funnel.map((f, i) => ({ label: f.label, value: f.value, note: i > 0 && a.funnel[0]!.value ? `${Math.round((f.value / a.funnel[0]!.value) * 100)}%` : undefined }))} format={(v) => String(v)} />
                </CardBody>
              </Card>
              <Card>
                <CardHeader title="Sessions" description={a.live ? `Live chat: ${a.live.chat} messages · ${a.live.questions} questions` : "The latest sessions."} />
                {a.sessions.length === 0 ? (
                  <CardBody><p className="text-sm text-muted">No sessions yet.</p></CardBody>
                ) : (
                  <div className="overflow-x-auto">
                    <table className={table.table}>
                      <thead className={table.head}>
                        <tr><th className={table.th}>Session</th><th className={table.th}>Registered</th><th className={table.th}>Attended</th><th className={table.th}>Offer clicks</th></tr>
                      </thead>
                      <tbody>
                        {a.sessions.map((x) => (
                          <tr key={x.at.toISOString()} className={table.row}>
                            <td className={`${table.td} text-muted`}>{zoneTime(x.at, w.timezone, TIME)}</td>
                            <td className={`${table.td} tabular-nums`}>{x.registered}</td>
                            <td className={`${table.td} tabular-nums`}>{x.attended} <span className="text-xs text-muted">({x.registered ? Math.round((x.attended / x.registered) * 100) : 0}%)</span></td>
                            <td className={`${table.td} tabular-nums`}>{x.clicked}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </div>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatTile label="Registrations" value={String(a.registrations)} hint={`${a.upcoming} upcoming`} />
              <StatTile label="Show-up rate" value={a.showRate === null ? "—" : `${a.showRate}%`} hint={`${a.attended} of ${a.pastRegistrations} attended`} />
              <StatTile label="Average watch time" value={`${a.avgWatchMinutes} min`} hint={`of ${w.durationMinutes} min`} />
              <StatTile label="Offer clicks" value={String(a.offerClicks)} hint={a.offerRate === null ? undefined : `${a.offerRate}% of attendees`} />
              <StatTile label="Replay viewers" value={String(a.replayViewers)} />
              <StatTile label="Handout downloads" value={String(a.handoutClicks)} />
              <StatTile label="Questions" value={String(a.questions)} hint={a.openQuestions ? `${a.openQuestions} waiting for an answer` : undefined} />
            </div>
            <div className="grid gap-6 lg:grid-cols-2">
              <Card>
                <CardHeader title="Still watching, by minute" description="Share of attendees who reached each point." />
                <CardBody>
                  {a.attended ? <DailyBars points={a.dropOff.map((d) => ({ day: String(d.minute), value: d.percent }))} format={(v) => `${v}%`} label="Still watching" xLabel={(m) => `${m} min`} /> : <p className="text-sm text-muted">Shows once people attend.</p>}
                </CardBody>
              </Card>
              <Card>
                <CardHeader title="Registrations per day" />
                <CardBody>{a.byDay.length ? <DailyBars points={a.byDay} format={(v) => String(v)} label="Registrations" /> : <p className="text-sm text-muted">No registrations yet.</p>}</CardBody>
              </Card>
            </div>
            {watch ? (
              <Card>
                <CardHeader
                  title="Watch time"
                  description={`Counted while the video plays and the page is open, on our own webinar page.${watch.pitchSeconds !== null ? ` Pitch at ${formatWatchTime(watch.pitchSeconds)}.` : " Set the pitch time in Setup to see who stayed for it."}`}
                />
                <CardBody className="space-y-6">
                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                    <StatTile label="Watched" value={String(watch.watchers)} hint="people with watch time" />
                    <StatTile label="Stayed to the pitch" value={watch.reachedPitchRate === null || watch.pitchSeconds === null ? "—" : `${watch.reachedPitchRate}%`} hint={watch.pitchSeconds === null ? "no pitch time set" : `${watch.reachedPitch} people`} />
                    <StatTile label="Average watched" value={`${watch.avgPercent}%`} hint={`of ${w.durationMinutes} min`} />
                    <StatTile label="Rejoins" value={String(watch.rejoins)} hint="came back after leaving" />
                  </div>
                  {watch.watchers ? (
                    <>
                      <RankedBars rows={watch.buckets.filter((b) => watch.pitchSeconds !== null || (b.key !== "pitch" && b.key !== "45plus")).map((b) => ({ label: b.key === "45plus" && watch.pitchSeconds === null ? "Over 45 min" : b.label, value: b.count, note: `${Math.round((b.count / watch.watchers) * 100)}%` }))} format={(v) => String(v)} />
                      <div className="overflow-x-auto">
                        <table className={table.table}>
                          <thead className={table.head}>
                            <tr>
                              <th className={table.th}>Name</th>
                              <th className={table.th}>Watched</th>
                              <th className={table.th}>%</th>
                              <th className={table.th}>Pitch</th>
                              <th className={table.th}>Joins</th>
                              <th className={table.th}>Skips</th>
                              <th className={table.th}>Last seen</th>
                            </tr>
                          </thead>
                          <tbody>
                            {watch.attendees.slice(0, 200).map((r) => (
                              <tr key={r.registrationId} className={table.row}>
                                <td className={table.td}>
                                  <Link href={`/s/${subAccountId}/contacts/${r.contactId}`} className="font-medium text-ink hover:underline">
                                    {r.name}
                                  </Link>
                                  {r.replay ? <span className="ml-1.5 text-xs text-muted">replay</span> : null}
                                </td>
                                <td className={`${table.td} tabular-nums`}>{formatWatchTime(r.watchSeconds)}</td>
                                <td className={`${table.td} tabular-nums`}>{r.percent}%</td>
                                <td className={table.td}>{r.reachedPitch ? <Badge tone="success">Stayed</Badge> : r.leftEarly ? <Badge tone="warning">Left before</Badge> : "—"}</td>
                                <td className={`${table.td} tabular-nums`}>{r.sessions}</td>
                                <td className={`${table.td} tabular-nums`}>{r.skips || "—"}</td>
                                <td className={`${table.td} text-muted`}>{r.lastSeenAt ? zoneTime(r.lastSeenAt, w.timezone, TIME) : "—"}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {watch.attendees.length > 200 ? <p className="text-xs text-muted">Showing the 200 who watched longest. The CSV has everyone.</p> : null}
                    </>
                  ) : (
                    <p className="text-sm text-muted">Shows once people watch on the webinar page.</p>
                  )}
                </CardBody>
              </Card>
            ) : null}
            {a.polls.length ? (
              <div className="grid gap-6 lg:grid-cols-2">
                {a.polls.map((p) => (
                  <Card key={p.id}>
                    <CardHeader title={p.question} description={`${p.options.reduce((s, o) => s + o.votes, 0)} answers`} />
                    <CardBody>
                      <RankedBars rows={p.options.map((o) => ({ label: o.label, value: o.votes }))} format={(v) => String(v)} />
                    </CardBody>
                  </Card>
                ))}
              </div>
            ) : null}
          </div>
        )
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Name</th>
                <th className={table.th}>Session</th>
                <th className={table.th}>Attended</th>
                <th className={table.th}>Offer</th>
              </tr>
            </thead>
            <tbody>
              {regs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-10 text-center">
                    <Users className="mx-auto size-6 text-muted" aria-hidden />
                    <p className="mt-2 text-sm font-medium text-ink">No registrations yet</p>
                    <p className="mt-1 text-sm text-muted">Share the registration page; people who sign up show here with their session and attendance.</p>
                  </td>
                </tr>
              ) : null}
              {regs.map((r) => (
                <tr key={r.id} className={table.row}>
                  <td className={table.td}>
                    <Link href={`/s/${subAccountId}/contacts/${r.contactId}`} className="font-medium text-ink hover:underline">
                      {r.name}
                    </Link>
                    <p className="text-xs text-muted">{r.email}</p>
                  </td>
                  <td className={`${table.td} text-muted`}>{zoneTime(r.sessionAt, w.timezone, TIME)}</td>
                  <td className={table.td}>{r.attendedAt ? "Yes" : "—"}</td>
                  <td className={table.td}>{r.offerClickedAt ? "Clicked" : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
