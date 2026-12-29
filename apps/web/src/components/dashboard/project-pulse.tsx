import type { ClientWorkspace } from "@asr/core";
import { formatProjectDate, summarizeProject } from "@asr/core/project-progress";
import type { UpdateItem as ProjectUpdate } from "@asr/core/project-updates";
import { ArrowRight, Bell, CheckCircle2, Rocket } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, buttonClass, Card, CardHeader, Skeleton } from "@/components/ui";
import { cn } from "@/components/ui/cn";

/** In the project card's place while it loads: the same size, so the widgets under it don't jump. */
export function ProjectPulseSkeleton() {
  return (
    <div className="mb-6" role="status" aria-label="Loading the project" data-testid="project-pulse-loading">
      <Card>
        <div className="flex items-center gap-5 p-5">
          <Skeleton className="size-20 shrink-0 rounded-full" />
          <div className="flex-1 space-y-2.5">
            <Skeleton className="h-5 w-56 max-w-full" />
            <Skeleton className="h-4 w-80 max-w-full" />
          </div>
        </div>
      </Card>
    </div>
  );
}

/**
 * The project at a glance on the Dashboard tab (docs/ONBOARDING-REVAMP.md §2): onboarding or project progress, what's
 * waiting on the client, and the latest updates. Replaces the old Client onboarding page's header and updates.
 */
export function ProjectPulse({ ws, base, updates, readAt, client }: { ws: ClientWorkspace; base: string; updates: ProjectUpdate[]; readAt: Date | null; client: boolean }) {
  const project = ws.project;
  const summary = project ? summarizeProject(project.phases) : null;
  const onboarding = !ws.onboardingDone;
  const current = summary?.phases.find((p) => p.status === "active" || p.status === "awaiting")?.name ?? null;
  const done = ws.checklist.filter((c) => c.done).length;
  const ratio = onboarding || !summary ? (ws.checklist.length ? done / ws.checklist.length : 1) : summary.percent / 100;
  const waiting = summary ? summary.clientPending.length : ws.checklist.length - done;
  const title = !project
    ? onboarding
      ? client ? "Let's get your project started" : "Onboarding in progress"
      : "Onboarding complete"
    : onboarding
      ? client ? "Let's get your project started" : "Waiting on onboarding"
      : summary!.stage.key === "complete"
        ? "Project complete 🎉"
        : summary!.stage.key === "pending_approval"
          ? client ? "We need your approval" : "With the client for approval"
          : client ? "We're building your project" : "In progress";
  const href = onboarding ? `${base}/dashboard/onboarding` : `${base}/dashboard/project`;
  return (
    <div className={cn("mb-6 grid gap-6", project && "xl:grid-cols-[minmax(0,1fr)_minmax(0,380px)]")} data-testid="project-pulse">
      <Card className="@container overflow-hidden">
        {/* By the card's own width, not the screen's (the menu takes 256px): ring and text over the actions, one row from 36rem. */}
        <div className="flex h-full flex-col gap-4 bg-gradient-to-br from-brand/10 to-transparent p-5 @xl:flex-row @xl:items-center @xl:gap-5">
          <div className="flex min-w-0 items-center gap-4 @xl:flex-1 @xl:gap-5">
          <div className="relative size-20 shrink-0">
            <svg viewBox="0 0 36 36" className="size-20 -rotate-90" aria-hidden>
              <circle cx="18" cy="18" r="15.5" fill="none" className="stroke-line" strokeWidth="3" />
              {/* Nothing done yet draws no arc: a round cap on a zero-length dash would show as a stray dot. */}
              {ratio > 0 ? <circle cx="18" cy="18" r="15.5" fill="none" className="stroke-brand" strokeWidth="3" strokeLinecap="round" strokeDasharray={`${(ratio * 97.4).toFixed(1)} 97.4`} data-testid="pulse-arc" /> : null}
            </svg>
            <span className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-lg font-bold text-ink tabular-nums">{onboarding || !summary ? `${done}/${ws.checklist.length}` : `${summary.percent}%`}</span>
              <span className="text-[10px] font-medium text-muted uppercase">{onboarding || !summary ? "onboarding" : "done"}</span>
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-lg font-semibold text-ink">{title}</p>
            <p className="mt-1 text-sm text-muted">
              {onboarding
                ? client
                  ? "Finish onboarding and our team starts work right away. It saves as you go."
                  : `The client has done ${done} of ${ws.checklist.length} onboarding steps.`
                : !project
                  ? "Launch the project from the Project overview."
                  : current
                    ? `Now: ${current}`
                    : "Our team is on it."}
            </p>
          </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 @xl:shrink-0 @xl:flex-col @xl:items-end">
            {waiting ? <Badge tone="warning">{waiting} waiting on {client ? "you" : "the client"}</Badge> : <Badge tone="success">Nothing waiting on {client ? "you" : "the client"}</Badge>}
            <Link href={href} className={buttonClass("primary", "sm")}>
              {onboarding ? (client ? "Continue onboarding" : "See onboarding") : "Project overview"} <ArrowRight className="size-4" />
            </Link>
          </div>
        </div>
      </Card>
      {project ? (
        <section id="updates" className="scroll-mt-20">
        <Card>
          <CardHeader title="Updates" description={updates.filter((u) => !readAt || u.at > readAt.toISOString()).length ? "New since your last visit" : "You're all caught up"} />
          <ul className="max-h-72 divide-y divide-line overflow-y-auto">
            {updates.slice(0, 8).map((u) => {
              const isNew = !readAt || u.at > readAt.toISOString();
              return (
                <li key={u.id} className={cn("px-5 py-3 text-sm", isNew && "bg-brand-soft/60")}>
                  <div className="flex items-start gap-2">
                    {u.kind === "live" ? <Rocket className="mt-0.5 size-4 shrink-0 text-brand" /> : u.kind === "nudge" ? <Bell className="mt-0.5 size-4 shrink-0 text-warning" /> : <CheckCircle2 className={cn("mt-0.5 size-4 shrink-0", u.kind === "review" ? "text-warning" : "text-success")} />}
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-ink">
                        {u.title}
                        {isNew ? <span className="ml-2 text-[10px] font-semibold tracking-wide text-brand uppercase">New</span> : null}
                      </p>
                      {u.body ? <p className="text-muted">{u.body}</p> : null}
                      <p className="mt-1 text-xs text-subtle">{formatProjectDate(u.at)}</p>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
        </section>
      ) : null}
    </div>
  );
}
