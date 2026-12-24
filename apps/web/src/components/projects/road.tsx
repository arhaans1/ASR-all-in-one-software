import { roadHeadline, type Journey, type RoadAudience } from "@asr/core/project-journey";
import { shortProjectDate, type ProjectSummary } from "@asr/core/project-progress";
import { Rocket } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { RoadSteps } from "./road-steps";

/**
 * The Road to launch (docs/PROJECTS.md "Dashboard tabs"), across the top of Projects & Tasks, the full project page and
 * the client's Project overview: where the project is, when the ads go live, what it waits for, how much is done, and
 * every milestone with its date. The team's copy is about the client; the client's is to them. No team-only data here.
 */
export function RoadCard({ journey, summary, audience, eyebrow, now = new Date(), className }: { journey: Journey | null; summary: ProjectSummary; audience: RoadAudience; eyebrow: string; now?: Date; className?: string }) {
  if (!summary.total) return null;
  const head = roadHeadline(journey, summary, audience);
  const team = audience === "team";
  const date = head.goLive ? `${head.goLive.estimate ? "~" : ""}${shortProjectDate(head.goLive.date)}` : null;
  const estimates = journey?.milestones.some((m) => m.date && m.dateKind === "estimate");
  return (
    <section aria-label="Road to launch" data-road className={cn("relative @container overflow-hidden rounded-2xl border border-line bg-surface shadow-xs", className)}>
      <div aria-hidden className="pointer-events-none absolute top-0 right-0 h-32 w-64 opacity-70 [background-image:radial-gradient(circle,var(--line-strong)_1px,transparent_1.2px)] [background-size:16px_16px] [mask-image:linear-gradient(to_bottom_left,black,transparent_65%)]" />
      <div aria-hidden className="pointer-events-none absolute right-6 -bottom-20 h-56 w-64 rounded-full bg-success/10 blur-3xl" />

      <div className="relative flex flex-col gap-3 px-4 pt-4 @2xl:flex-row @2xl:items-start @2xl:justify-between @2xl:px-6">
        <div className="min-w-0">
          <p className="truncate text-[11px] font-semibold tracking-[0.14em] text-muted uppercase">
            <span className="@2xl:hidden">Road to launch</span>
            <span className="hidden @2xl:inline">{eyebrow}</span>
          </p>
          <h3 className="mt-1 text-base leading-snug font-bold tracking-[0.05em] break-words text-success-strong uppercase @2xl:text-lg" data-road-title>
            {head.title}
          </h3>
          {date || head.waitingOn ? (
            <p className="mt-1 text-sm text-muted">
              {date ? <span className="text-ink/80">{head.goLive!.launch ? "Expected go-live" : "Expected finish"} {date}</span> : null}
              {date && head.waitingOn ? <span aria-hidden className="mx-1.5 text-warning">·</span> : null}
              {head.waitingOn ? (
                <span className="font-medium text-warning-strong" data-road-waiting>
                  {team ? "Waiting on client" : "Waiting on you"}: {head.waitingOn.name}
                  {head.waitingOn.more ? ` +${head.waitingOn.more} more` : ""}
                </span>
              ) : null}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-stretch gap-2">
          {head.goLive?.launch ? (
            <div className="hidden items-center gap-2 rounded-xl border border-success/30 bg-success/10 px-3 py-2 text-success-strong @2xl:flex">
              <Rocket className="size-4" aria-hidden />
              <p className="leading-tight">
                <span className="block text-[10px] font-semibold tracking-wider uppercase">Ads go live</span>
                <span className="block text-sm font-bold">{head.goLive.estimate ? "~" : ""}{shortProjectDate(head.goLive.date, true)}</span>
              </p>
            </div>
          ) : null}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-line bg-surface-muted/60 px-3 py-1.5">
            <ProgressRing percent={summary.percent} />
            <dl className="flex gap-4 text-center">
              <Stat label="Done" value={summary.done} className="text-success-strong" />
              <Stat label="With us" value={summary.teamPending.length} className="text-ink" />
              <Stat label={team ? "With client" : "Needs you"} value={summary.clientPending.length} className={summary.clientPending.length ? "text-warning-strong" : "text-ink"} />
            </dl>
            {head.goLive?.launch ? (
              <p className="inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap text-success-strong @2xl:hidden">
                <Rocket className="size-3.5" aria-hidden /> Ads go live {date}
              </p>
            ) : null}
          </div>
        </div>
      </div>

      {journey ? <RoadSteps milestones={journey.milestones} audience={audience} today={shortProjectDate(now)} /> : <div className="h-4" />}

      {estimates ? (
        <p className="relative border-t border-line bg-surface-muted/40 px-4 py-2 text-xs leading-relaxed text-muted @2xl:px-6">
          {team
            ? "Dates marked ~ are estimates from each phase’s due rule. They move as the client finishes onboarding and gives approvals."
            : "Dates marked ~ are estimates. They move with you: finishing onboarding and giving approvals sooner brings your launch closer."}
        </p>
      ) : null}
    </section>
  );
}

function Stat({ label, value, className }: { label: string; value: number; className: string }) {
  return (
    <div className="flex flex-col-reverse">
      <dt className="mt-0.5 text-[10px] font-medium tracking-wider whitespace-nowrap text-muted uppercase">{label}</dt>
      <dd className={cn("text-base leading-none font-bold tabular-nums", className)}>{value}</dd>
    </div>
  );
}

/** How much of the project is done, as a ring with the number in it. */
export function ProgressRing({ percent, size = 42, stroke = 4 }: { percent: number; size?: number; stroke?: number }) {
  const r = (size - stroke) / 2;
  const around = 2 * Math.PI * r;
  const p = Math.min(100, Math.max(0, percent));
  return (
    <span role="progressbar" aria-label="Project progress" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100} className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--success)" strokeWidth={stroke} strokeLinecap="round" strokeDasharray={around} strokeDashoffset={around * (1 - p / 100)} className={cn("transition-[stroke-dashoffset] duration-500", !p && "opacity-0")} />
      </svg>
      <span className="absolute text-[11px] font-bold text-ink tabular-nums">{p}%</span>
    </span>
  );
}
