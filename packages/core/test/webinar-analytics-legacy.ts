import { webinarLiveMessages, webinarPollVotes, webinarQuestions, webinarRegistrations, type UserTx } from "@asr/db";
import { asc, eq, sql } from "drizzle-orm";
import { getWebinar } from "../src";
import { parseInteractions, type PollMoment } from "../src/webinar-interactions";

/** The webinar page's analytics as of #284, copied unchanged, so the new single read can be compared with it. */
export async function legacyWebinarAnalytics(tx: UserTx, subAccountId: string, webinarId: string) {
  const w = await getWebinar(tx, subAccountId, webinarId);
  if (!w) return null;
  const regs = await tx
    .select({ sessionAt: webinarRegistrations.sessionAt, registeredAt: webinarRegistrations.registeredAt, attendedAt: webinarRegistrations.attendedAt, offerClickedAt: webinarRegistrations.offerClickedAt, handoutClickedAt: webinarRegistrations.handoutClickedAt, replayAt: webinarRegistrations.replayAt, watchSeconds: webinarRegistrations.watchSeconds, maxOffsetSeconds: webinarRegistrations.maxOffsetSeconds })
    .from(webinarRegistrations)
    .where(eq(webinarRegistrations.webinarId, webinarId));
  const votes = await tx.select({ pollId: webinarPollVotes.pollId, choice: webinarPollVotes.choice, n: sql<number>`count(*)::int` }).from(webinarPollVotes).where(eq(webinarPollVotes.webinarId, webinarId)).groupBy(webinarPollVotes.pollId, webinarPollVotes.choice).orderBy(asc(webinarPollVotes.pollId));
  const questions = await tx.select({ n: sql<number>`count(*)::int`, open: sql<number>`count(*) filter (where answer is null and not hidden)::int` }).from(webinarQuestions).where(eq(webinarQuestions.webinarId, webinarId));
  const now = Date.now();
  const past = regs.filter((r) => r.sessionAt.getTime() < now);
  const attended = regs.filter((r) => r.attendedAt);
  const minutes = Math.max(1, w.durationMinutes);
  const step = minutes > 120 ? 5 : minutes > 60 ? 2 : 1;
  const dropOff: { minute: number; percent: number }[] = [];
  for (let m = 0; m <= minutes; m += step) dropOff.push({ minute: m, percent: attended.length ? Math.round((attended.filter((r) => r.maxOffsetSeconds >= m * 60).length / attended.length) * 100) : 0 });
  const byDay = new Map<string, number>();
  for (const r of regs) {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: w.timezone }).format(r.registeredAt);
    byDay.set(day, (byDay.get(day) ?? 0) + 1);
  }
  const polls = parseInteractions(w.interactions).filter((i): i is PollMoment => i.type === "poll");
  const halfway = (w.durationMinutes * 60) / 2;
  const sessions = new Map<string, { at: Date; registered: number; attended: number; clicked: number }>();
  for (const r of regs) {
    const k = r.sessionAt.toISOString();
    const e = sessions.get(k) ?? { at: r.sessionAt, registered: 0, attended: 0, clicked: 0 };
    e.registered += 1;
    if (r.attendedAt) e.attended += 1;
    if (r.offerClickedAt) e.clicked += 1;
    sessions.set(k, e);
  }
  const live =
    w.kind === "live"
      ? (
          await tx
            .select({ chat: sql<number>`count(*) filter (where kind = 'chat')::int`, questions: sql<number>`count(*) filter (where kind = 'question')::int` })
            .from(webinarLiveMessages)
            .where(eq(webinarLiveMessages.webinarId, webinarId))
        )[0] ?? { chat: 0, questions: 0 }
      : null;
  return {
    funnel: [
      { label: "Registered", value: past.length },
      { label: "Attended", value: attended.length },
      { label: "Watched half", value: attended.filter((r) => r.maxOffsetSeconds >= halfway).length },
      { label: "Clicked the offer", value: past.filter((r) => r.offerClickedAt).length },
    ],
    sessions: [...sessions.values()].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 15),
    live,
    registrations: regs.length,
    upcoming: regs.length - past.length,
    pastRegistrations: past.length,
    attended: attended.length,
    showRate: past.length ? Math.round((attended.length / past.length) * 100) : null,
    replayViewers: regs.filter((r) => r.replayAt).length,
    avgWatchMinutes: attended.length ? Math.round(attended.reduce((s, r) => s + r.watchSeconds, 0) / attended.length / 60) : 0,
    offerClicks: regs.filter((r) => r.offerClickedAt).length,
    offerRate: attended.length ? Math.round((regs.filter((r) => r.offerClickedAt).length / attended.length) * 100) : null,
    handoutClicks: regs.filter((r) => r.handoutClickedAt).length,
    questions: questions[0]?.n ?? 0,
    openQuestions: questions[0]?.open ?? 0,
    dropOff,
    byDay: [...byDay.entries()].sort().slice(-30).map(([day, n]) => ({ day, value: n })),
    polls: polls.map((p) => ({ id: p.id, question: p.question, options: p.options.map((label, i) => ({ label, votes: votes.find((v) => v.pollId === p.id && v.choice === i)?.n ?? 0 })) })),
  };
}
