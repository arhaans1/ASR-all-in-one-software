/**
 * The client's updates inbox, worked out from the task board (nothing for the team to type):
 * finished work, finished stages, work ready for review, "your ads are live", and a daily 10am
 * nudge listing what is still waiting on the client.
 */
import { isApprovalTask, isClientTask, isOnboardingTask, summarizeProject, type PhaseLike, type ProjectTaskLike } from "./project-progress";

export type UpdateKind = "welcome" | "done" | "stage" | "review" | "live" | "nudge";
/** Where an update's button takes the client on their page. */
export type UpdateTarget = "steps" | "progress" | "results";

export interface UpdateItem {
  id: string;
  kind: UpdateKind;
  title: string;
  body?: string;
  /** Nudges: what is still pending. */
  items?: string[];
  at: string;
  action?: { label: string; target: UpdateTarget };
}

const NUDGE_HOUR_IST = 10;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const LAUNCH_PHASE = /launch/i;
const LAUNCH_TASK = /launch (the )?ad|ad launch/i;

/** The most recent 10am (India time) at or before now. */
export function lastNudgeTime(now: Date = new Date()): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const slot = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), NUDGE_HOUR_IST, 0, 0));
  if (slot.getTime() > ist.getTime()) slot.setUTCDate(slot.getUTCDate() - 1);
  return new Date(slot.getTime() - IST_OFFSET_MS).toISOString();
}

const iso = (d: string | Date | null | undefined) => (d == null ? null : new Date(d).toISOString());
const latest = (dates: (string | Date | null | undefined)[]) => (dates.map(iso).filter(Boolean) as string[]).sort().pop() ?? null;

export function buildUpdates<T extends ProjectTaskLike>(phases: PhaseLike<T>[], project: { createdAt: string | Date; adsLinked?: boolean }, now: Date = new Date()): UpdateItem[] {
  const createdAt = iso(project.createdAt)!;
  const ordered = [...phases]
    .sort((a, b) => a.position - b.position)
    .filter((c) => c.tasks.length > 0)
    .map((c) => ({ ...c, tasks: [...c.tasks].sort((a, b) => a.position - b.position) }));
  const summary = summarizeProject(ordered, now);
  const items: UpdateItem[] = [];

  items.push({
    id: "welcome",
    kind: "welcome",
    title: "Welcome to your project",
    body: "Updates from our team show up here: finished work, things to review, and anything we need from you.",
    at: createdAt,
  });

  const last = ordered[ordered.length - 1];
  const launchPhase = last && LAUNCH_PHASE.test(last.name) ? last : null;
  let liveAnnounced = false;
  const live = (id: string, at: string): UpdateItem => ({
    id,
    kind: "live",
    title: "Your ads are live 🚀",
    body: "Your campaigns are running. Follow your results as they come in.",
    at,
    action: project.adsLinked ? { label: "See results", target: "results" } : undefined,
  });

  // When each client task became something they could do (for the daily nudge).
  const actionableSince = new Map<string, string>();
  let previousPhasesDoneAt = createdAt;
  let teamWorkDoneAt: string | null = createdAt;

  ordered.forEach((phase, index) => {
    const phaseDone = phase.tasks.every((t) => t.done);
    const next = ordered.slice(index + 1).find((p) => p.tasks.some((t) => !t.done)) ?? ordered[index + 1];

    for (const task of phase.tasks) {
      if (isApprovalTask(task)) {
        if (teamWorkDoneAt) {
          actionableSince.set(task.id, teamWorkDoneAt);
          items.push({
            id: `review-${task.id}`,
            kind: "review",
            title: "Ready for your review",
            body: `${task.name}. Please take a look and approve it so we can move on.`,
            at: teamWorkDoneAt,
            action: task.done ? undefined : { label: "Review now", target: "steps" },
          });
        }
      } else if (isClientTask(task)) {
        actionableSince.set(task.id, isOnboardingTask(task) ? createdAt : previousPhasesDoneAt);
      }

      const doneAt = iso(task.completedAt);
      if (!isClientTask(task) && task.done && doneAt) {
        if (LAUNCH_TASK.test(task.name)) {
          liveAnnounced = true;
          items.push(live(`live-${task.id}`, doneAt));
        } else {
          items.push({ id: `done-${task.id}`, kind: "done", title: `Completed: ${task.name}`, body: `Our team has finished this as part of ${phase.name}.`, at: doneAt });
        }
      }

      if (!isClientTask(task)) {
        if (!task.done) teamWorkDoneAt = null;
        else if (teamWorkDoneAt) teamWorkDoneAt = latest([teamWorkDoneAt, task.completedAt]) ?? teamWorkDoneAt;
      }
    }

    const doneAt = phaseDone ? latest(phase.tasks.map((t) => t.completedAt)) : null;
    if (doneAt) {
      if (phase === launchPhase && !liveAnnounced) {
        liveAnnounced = true;
        items.push(live(`live-${phase.id}`, doneAt));
      } else if (phase !== launchPhase) {
        const onboarding = phase.tasks.some(isOnboardingTask);
        items.push({
          id: `stage-${phase.id}`,
          kind: "stage",
          title: onboarding ? "Onboarding complete 🎉" : `${phase.name} is complete 🎉`,
          body: onboarding ? `Thank you! Our team is now working on ${next && next !== phase ? next.name : "your project"}.` : next && next !== phase ? `Next up: ${next.name}.` : undefined,
          at: doneAt,
          action: { label: "See progress", target: "progress" },
        });
      }
      previousPhasesDoneAt = latest([previousPhasesDoneAt, doneAt]) ?? previousPhasesDoneAt;
    }
  });

  // Daily 10am nudge: what the client could already do before today's 10am and still hasn't.
  const nudgeAt = lastNudgeTime(now);
  const pending = summary.clientPending.filter((t) => (actionableSince.get(t.id) ?? createdAt) < nudgeAt);
  if (pending.length > 0) {
    items.push({
      id: `nudge-${nudgeAt.slice(0, 10)}`,
      kind: "nudge",
      title: pending.length === 1 ? `Still pending: ${pending[0]!.name}` : `${pending.length} things are still waiting on you`,
      body: `Your project moves as soon as ${pending.length === 1 ? "this is" : "these are"} done. It only takes a few minutes.`,
      items: pending.length === 1 ? undefined : pending.map((t) => t.name),
      at: nudgeAt,
      action: { label: "Do it now", target: "steps" },
    });
  }

  const nowIso = now.toISOString();
  return items
    .map((item, seq) => ({ item, seq }))
    .filter(({ item }) => item.at && item.at <= nowIso)
    .sort((a, b) => (a.item.at === b.item.at ? b.seq - a.seq : a.item.at < b.item.at ? 1 : -1))
    .map(({ item }) => item)
    .slice(0, 40);
}

export const countUnread = (items: UpdateItem[], readAt: string | Date | null | undefined) => {
  const r = iso(readAt);
  return items.filter((i) => !r || i.at > r).length;
};
