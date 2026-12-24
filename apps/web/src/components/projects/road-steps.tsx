"use client";

import { milestoneTag, type Milestone, type MilestoneGroup, type RoadAudience } from "@asr/core/project-journey";
import { shortProjectDate } from "@asr/core/project-progress";
import { Check, Flag, MapPin, Rocket, ThumbsUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/components/ui/cn";

const GROUPS: Record<MilestoneGroup, string> = { start: "Getting you set up", build: "We build your funnel", launch: "Go live" };

/** The milestones: across on a wide card (it scrolls to where the project is), a short list of steps on a narrow one. */
export function RoadSteps({ milestones, audience, today }: { milestones: Milestone[]; audience: RoadAudience; today: string }) {
  return (
    <>
      <Across milestones={milestones} audience={audience} today={today} />
      <Down milestones={milestones} audience={audience} today={today} />
    </>
  );
}

const dateOf = (m: Milestone) => (m.date ? `${m.dateKind === "estimate" ? "~" : ""}${shortProjectDate(m.date)}` : "—");
const dateTitle = (m: Milestone) => (m.dateKind === "estimate" ? "Estimate" : m.dateKind === "due" ? (m.overdue ? "Was due" : "Due") : "Done");
const reached = (m: Milestone | undefined) => m?.status === "done" || m?.status === "current";

function Across({ milestones, audience, today }: { milestones: Milestone[]; audience: RoadAudience; today: string }) {
  const n = milestones.length;
  const at = milestones.findIndex((m) => m.status === "current");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (el && at >= 0 && el.scrollWidth > el.clientWidth) el.scrollLeft = ((at + 0.5) / n) * el.scrollWidth - el.clientWidth / 2;
  }, [at, n]);
  const groups: { group: MilestoneGroup; start: number; span: number }[] = [];
  milestones.forEach((m, i) => {
    const last = groups.at(-1);
    if (last?.group === m.group) last.span += 1;
    else groups.push({ group: m.group, start: i, span: 1 });
  });
  const cols = { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` };
  return (
    <div ref={box} tabIndex={0} role="group" aria-label="Milestones" className="relative hidden overflow-x-auto px-3 pt-3 pb-3 @2xl:block" data-road-across>
      <div style={{ minWidth: n * 92 }}>
        <div className="grid" style={cols} aria-hidden>
          {groups.map((g) => (
            <div key={g.start} className="px-2" style={{ gridColumn: `${g.start + 1} / span ${g.span}` }}>
              <p className="truncate text-center text-xs font-medium text-success-strong italic">{GROUPS[g.group]}</p>
              <div className="mt-1 h-1.5 rounded-t-md border-x-2 border-t-2 border-success/30" />
            </div>
          ))}
        </div>
        <ol className="mt-1.5 grid" style={cols}>
          {milestones.map((m, i) => (
            <li key={m.id} className="flex flex-col items-center" data-milestone={m.kind} data-status={m.status} aria-current={m.status === "current" ? "step" : undefined}>
              <div className="flex h-[3.75rem] w-full flex-col items-center justify-end px-1 text-center">
                <Tag m={m} audience={audience} />
                <span title={m.title} className={cn("mt-1 line-clamp-2 text-[13px] leading-tight", m.status === "current" ? "font-semibold text-ink" : m.status === "done" ? "font-medium text-ink/80" : "text-muted")}>{m.title}</span>
              </div>
              <div className="flex h-8 items-center">{m.status === "current" ? <Here today={today} pointer /> : null}</div>
              <div className="relative flex h-10 w-full items-center justify-center">
                {i > 0 ? <Line className="right-1/2 left-0" on={reached(m)} fade={m.status === "current"} /> : null}
                {i < n - 1 ? <Line className="right-0 left-1/2" on={reached(milestones[i + 1])} fade={milestones[i + 1]!.status === "current"} first /> : null}
                <Node m={m} />
              </div>
              <span title={dateTitle(m)} className={cn("mt-0.5 text-[11px] font-semibold tracking-wide uppercase tabular-nums", dateTone(m))}>{dateOf(m)}</span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

const dateTone = (m: Milestone) => (m.overdue && m.status !== "done" ? "text-danger" : m.status === "current" ? "text-success-strong" : m.status === "done" ? "text-ink/80" : "text-muted");

/** On a phone: the first step, the ones around "You're here", the client's approval and the launch; the rest on demand. */
function Down({ milestones, audience, today }: { milestones: Milestone[]; audience: RoadAudience; today: string }) {
  const [all, setAll] = useState(false);
  const at = milestones.findIndex((m) => m.status === "current");
  const near = at < 0 ? milestones.length - 1 : at;
  const short = milestones.filter((m, i) => i === 0 || Math.abs(i - near) <= 1 || m.kind === "launch" || (m.kind === "approval" && m.status !== "done") || i === milestones.length - 1);
  const shown = all ? milestones : short;
  const hidden = milestones.length - short.length;
  return (
    <div className="relative px-4 pt-3 pb-3 @2xl:hidden" data-road-down>
      <ol>
        {shown.map((m, i) => {
          const next = shown[i + 1];
          const newGroup = i === 0 || shown[i - 1]!.group !== m.group;
          return (
            <li key={m.id} data-milestone={m.kind} data-status={m.status} aria-current={m.status === "current" ? "step" : undefined} className="relative flex gap-2.5">
              <div className="relative flex w-7 shrink-0 justify-center">
                {i > 0 ? <Rail on={reached(m)} className={newGroup ? "top-0 h-10" : "top-0 h-5"} /> : null}
                {next ? <Rail on={reached(next)} className={newGroup ? "top-10 bottom-0" : "top-5 bottom-0"} /> : null}
                <span className={cn("relative flex h-10 items-center justify-center", newGroup && "mt-5")}><Node m={m} small /></span>
              </div>
              <div className="min-w-0 flex-1">
                {newGroup ? <p className="h-5 text-xs font-medium text-success-strong italic">{GROUPS[m.group]}</p> : null}
                <div className={cn("my-1 rounded-xl px-2.5 py-1.5", m.status === "current" && "border border-success/30 bg-success/10")}>
                  <div className="flex items-center gap-2">
                    <Tag m={m} audience={audience} />
                    <span title={m.title} className={cn("min-w-0 flex-1 truncate text-sm", m.status === "current" ? "font-semibold text-ink" : m.status === "done" ? "font-medium text-ink/80" : "text-muted")}>{m.title}</span>
                    <span title={dateTitle(m)} className={cn("shrink-0 text-[11px] font-semibold uppercase tabular-nums", dateTone(m))}>{dateOf(m)}</span>
                  </div>
                  {m.status === "current" ? <div className="mt-1.5"><Here today={today} /></div> : null}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {hidden ? (
        <button type="button" onClick={() => setAll(!all)} aria-expanded={all} className="mt-1 ml-9 rounded-md px-2.5 py-1 text-xs font-medium text-brand hover:underline">
          {all ? "Show fewer steps" : `Show all ${milestones.length} steps`}
        </button>
      ) : null}
    </div>
  );
}

function Here({ today, pointer }: { today: string; pointer?: boolean }) {
  return (
    <span className="relative inline-flex items-center gap-1 rounded-full bg-ink px-2.5 py-1 text-[11px] leading-none font-semibold whitespace-nowrap text-surface shadow-sm">
      <MapPin className="size-3 text-success" aria-hidden />
      You&rsquo;re here · {today}
      {pointer ? <span aria-hidden className="absolute -bottom-1 left-1/2 size-2 -translate-x-1/2 rotate-45 bg-ink" /> : null}
    </span>
  );
}

function Tag({ m, audience }: { m: Milestone; audience: RoadAudience }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold tracking-[0.08em] whitespace-nowrap uppercase [&_svg]:size-3",
        m.status === "current" ? "bg-success-strong text-surface" : m.status === "done" ? "bg-success/10 text-success-strong ring-1 ring-success/25 ring-inset" : m.kind === "approval" ? "bg-warning/10 text-warning-strong ring-1 ring-warning/25 ring-inset" : "bg-surface-muted text-muted",
      )}
    >
      {m.kind === "approval" ? <ThumbsUp aria-hidden /> : m.kind === "launch" ? <Rocket aria-hidden /> : null}
      {milestoneTag(m, audience)}
    </span>
  );
}

/** Half of the line between two milestones: green behind you, dashed ahead. */
function Line({ on, fade, first, className }: { on: boolean; fade: boolean; first?: boolean; className: string }) {
  return (
    <span
      aria-hidden
      className={cn("absolute top-1/2 h-1 -translate-y-1/2", className, on ? (fade ? (first ? "bg-success/45" : "bg-gradient-to-r from-success/45 to-success") : "bg-success") : "[background-image:repeating-linear-gradient(90deg,var(--line-strong)_0_6px,transparent_6px_12px)]")}
    />
  );
}
function Rail({ on, className }: { on: boolean; className: string }) {
  return <span aria-hidden className={cn("absolute left-1/2 w-1 -translate-x-1/2", className, on ? "bg-success" : "[background-image:repeating-linear-gradient(180deg,var(--line-strong)_0_6px,transparent_6px_12px)]")} />;
}

function Node({ m, small }: { m: Milestone; small?: boolean }) {
  if (m.kind === "launch")
    return (
      <span className={cn("relative z-10 flex items-center justify-center rounded-full ring-4 ring-success/20", small ? "size-7" : "size-10", m.status === "done" ? "bg-success text-surface" : "bg-surface text-success-strong")}>
        <Rocket className="size-4" aria-hidden />
      </span>
    );
  if (m.status === "done")
    return (
      <span className="relative z-10 flex size-5 items-center justify-center rounded-full bg-success text-surface ring-4 ring-surface">
        <Check className="size-3" strokeWidth={3} aria-hidden />
        <span className="sr-only">Done</span>
      </span>
    );
  if (m.status === "current")
    return (
      <span className={cn("relative z-10 flex items-center justify-center rounded-full bg-success/20", small ? "size-8" : "size-10")}>
        <span className="size-5 rounded-full border-4 border-success bg-surface" />
      </span>
    );
  return (
    <span className={cn("relative z-10 flex items-center justify-center rounded-full border-2 bg-surface ring-4 ring-surface", m.kind === "approval" ? "size-6 border-warning/60 text-warning" : "size-4 border-line-strong")}>
      {m.kind === "approval" ? <Flag className="size-3" aria-hidden /> : null}
    </span>
  );
}
