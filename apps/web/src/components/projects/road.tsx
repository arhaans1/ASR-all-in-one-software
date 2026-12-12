import type { Journey, Milestone } from "@asr/core/project-journey";
import { Check, Flag, Rocket } from "lucide-react";
import { cn } from "@/components/ui/cn";

const fmt = (d: string | null) => (d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" }) : "");

function dateLine(m: Milestone) {
  if (!m.date) return "";
  if (m.dateKind === "done") return fmt(m.date);
  if (m.dateKind === "due") return `${m.overdue ? "Was due" : "Due"} ${fmt(m.date)}`;
  return `~${fmt(m.date)}`;
}

function Dot({ m }: { m: Milestone }) {
  return (
    <span
      className={cn(
        "relative z-10 flex size-7 shrink-0 items-center justify-center rounded-full border-2 bg-surface [&_svg]:size-3.5",
        m.status === "done" && "border-brand bg-brand text-on-brand",
        m.status === "current" && "border-brand text-brand ring-4 ring-brand/15",
        m.status === "upcoming" && "border-line text-muted",
      )}
    >
      {m.status === "done" ? <Check /> : m.kind === "launch" ? <Rocket /> : m.kind === "approval" ? <Flag /> : <span className="size-1.5 rounded-full bg-current" />}
    </span>
  );
}

/**
 * The road to launch: a line of milestones that fills in as they are done. "You're here" marks
 * the current one. Horizontal on wide screens, a vertical list on phones (always vertical in a narrow column).
 */
export function RoadToLaunch({ journey, audience, vertical = false }: { journey: Journey; audience: "team" | "client"; vertical?: boolean }) {
  const done = journey.milestones.filter((m) => m.status === "done").length;
  const fill = journey.milestones.length > 1 ? (Math.max(0, done - (journey.current ? 0 : 1)) / (journey.milestones.length - 1)) * 100 : 0;
  const waitLabel = audience === "client" ? "Waiting on you" : "Waiting on client";
  const tag = (m: Milestone) => (audience === "team" && m.kind === "approval" ? "Client approval" : m.tag);

  return (
    <div>
      {/* Wide screens */}
      <ol className={cn("relative hidden grid-flow-col", !vertical && "md:grid")} style={{ gridTemplateColumns: `repeat(${journey.milestones.length}, minmax(0, 1fr))` }}>
        <span aria-hidden className="absolute top-3.5 right-[calc(50%/var(--n))] left-[calc(50%/var(--n))] h-0.5 bg-line" style={{ ["--n" as string]: journey.milestones.length }} />
        <span aria-hidden className="absolute top-3.5 left-[calc(50%/var(--n))] h-0.5 bg-brand transition-all" style={{ ["--n" as string]: journey.milestones.length, width: `calc((100% - 100%/var(--n)) * ${fill / 100})` }} />
        {journey.milestones.map((m) => (
          <li key={m.id} className="flex min-w-0 flex-col items-center px-1 text-center">
            <Dot m={m} />
            <span className="mt-2 text-[11px] font-semibold tracking-wide text-muted uppercase">{tag(m)}</span>
            <span className={cn("mt-0.5 line-clamp-2 text-sm font-medium", m.status === "upcoming" ? "text-muted" : "text-ink")}>{m.title}</span>
            <span className={cn("mt-0.5 text-xs", m.overdue ? "font-medium text-danger" : "text-muted")}>{dateLine(m)}</span>
            {m.status === "current" ? (
              <span className="mt-1.5 rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-medium text-brand">{m.waitingOnClient ? waitLabel : "You're here"}</span>
            ) : null}
          </li>
        ))}
      </ol>

      {/* Phones */}
      <ol className={cn("space-y-0", !vertical && "md:hidden")}>
        {journey.milestones.map((m, i) => (
          <li key={m.id} className="relative flex gap-3 pb-4 last:pb-0">
            {i < journey.milestones.length - 1 ? <span aria-hidden className={cn("absolute top-7 bottom-0 left-3.5 w-0.5 -translate-x-1/2", m.status === "done" ? "bg-brand" : "bg-line")} /> : null}
            <Dot m={m} />
            <div className="min-w-0 pt-0.5">
              <p className="text-[11px] font-semibold tracking-wide text-muted uppercase">{tag(m)}</p>
              <p className={cn("text-sm font-medium", m.status === "upcoming" ? "text-muted" : "text-ink")}>{m.title}</p>
              <p className={cn("text-xs", m.overdue ? "font-medium text-danger" : "text-muted")}>
                {dateLine(m)}
                {m.status === "current" ? <span className="ml-2 rounded-full bg-brand-soft px-2 py-0.5 font-medium text-brand">{m.waitingOnClient ? waitLabel : "You're here"}</span> : null}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
