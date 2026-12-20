"use client";

import type { SocialPostItem } from "@asr/core";
import { SOCIAL_STATUS_LABELS } from "@asr/core/social-client";
import { ChevronLeft, ChevronRight, Film, Images } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, useSyncExternalStore, useTransition } from "react";
import { toast } from "sonner";
import { Badge, ButtonLink, cn } from "@/components/ui";
import { rescheduleSocialPostAction } from "./actions";

export type PlannerView = "month" | "week" | "list";

const MOVABLE = new Set(["draft", "pending_approval", "scheduled", "failed"]);
const TONE: Record<string, "neutral" | "brand" | "success" | "danger" | "warning"> = {
  draft: "neutral",
  pending_approval: "warning",
  scheduled: "brand",
  publishing: "brand",
  posted: "success",
  partial: "warning",
  failed: "danger",
};
const DOT: Record<string, string> = { facebook: "bg-[#1877F2]", instagram: "bg-[#E1306C]" };
const noSubscribe = () => () => {};

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit" });
const monthTitle = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric" });
const dayTitle = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short" });
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function addDays(d: Date, n: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
function startOfWeek(d: Date) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  return addDays(x, -((x.getDay() + 6) % 7));
}

/** The planner's calendar. Posts show in the viewer's own time zone; dragging one keeps its time of day. */
export function PlannerCalendar({ subAccountId, posts, view, anchor, canMove }: { subAccountId: string; posts: SocialPostItem[]; view: PlannerView; anchor: string; canMove: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [over, setOver] = useState<string | null>(null);
  const base = `/s/${subAccountId}/social`;
  const anchorDate = new Date(`${anchor}T12:00:00`);

  // On a phone seven day columns are too narrow to read: open on the list unless a view was picked.
  const pickedView = useSearchParams().get("view");
  useEffect(() => {
    if (!pickedView && window.matchMedia("(max-width: 639px)").matches) router.replace(`${base}?view=list&date=${anchor}`);
    // Only when the page opens without a view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedView]);

  const byDay = useMemo(() => {
    const m = new Map<string, SocialPostItem[]>();
    for (const p of posts) {
      if (!p.scheduledAt) continue;
      const k = dayKey(new Date(p.scheduledAt));
      m.set(k, [...(m.get(k) ?? []), p]);
    }
    return m;
  }, [posts]);
  const undated = posts.filter((p) => !p.scheduledAt);
  // Days and times are the device's own, which the server can't know: the calendar renders in the browser only (the server's
  // version would never match it, so React would throw it away with an error and a flash of times in the server's zone).
  const inBrowser = useSyncExternalStore(noSubscribe, () => true, () => false);
  if (!inBrowser) return <div className="h-96 animate-pulse rounded-xl border border-line bg-surface-muted" aria-busy="true" aria-label="Loading the planner" />;

  const move = (postId: string, day: Date) => {
    const post = posts.find((p) => p.id === postId);
    if (!post) return;
    const old = post.scheduledAt ? new Date(post.scheduledAt) : null;
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), old ? old.getHours() : 10, old ? old.getMinutes() : 0);
    if (old && dayKey(old) === dayKey(at)) return;
    start(async () => {
      const r = await rescheduleSocialPostAction(subAccountId, postId, at.toISOString());
      if ("error" in r) toast.error(r.error);
      else {
        toast.success(`Moved to ${dayTitle.format(at)}, ${time.format(at)}.`);
        router.refresh();
      }
    });
  };

  const nav = (delta: number) => {
    const d = view === "month" ? new Date(anchorDate.getFullYear(), anchorDate.getMonth() + delta, 1) : addDays(anchorDate, delta * (view === "week" ? 7 : 30));
    return `${base}?view=${view}&date=${dayKey(d)}`;
  };

  const card = (p: SocialPostItem, compact = true) => {
    const movable = canMove && MOVABLE.has(p.status);
    const platforms = [...new Set(p.targets.map((t) => t.platform))];
    return (
      <Link
        key={p.id}
        href={`${base}/${p.id}`}
        draggable={movable}
        onDragStart={(e) => {
          e.dataTransfer.setData("text/plain", p.id);
          e.dataTransfer.effectAllowed = "move";
        }}
        className={cn(
          "block rounded-md border border-line bg-surface px-1.5 py-1 text-left text-xs shadow-xs hover:border-brand/50",
          movable && "cursor-grab active:cursor-grabbing",
          p.status === "failed" && "border-danger/40",
          p.status === "pending_approval" && "border-warning/50",
        )}
        title={`${SOCIAL_STATUS_LABELS[p.status]}${p.body ? `: ${p.body.slice(0, 120)}` : ""}`}
      >
        <span className="flex items-center gap-1">
          {platforms.map((pl) => (
            <span key={pl} className={cn("size-2 shrink-0 rounded-full", DOT[pl])} aria-label={pl} />
          ))}
          {p.scheduledAt ? <span className="font-medium text-ink">{time.format(new Date(p.scheduledAt))}</span> : null}
          {p.media.some((m) => m.kind === "video") ? <Film className="size-3 text-muted" aria-label="Video" /> : p.media.length ? <Images className="size-3 text-muted" aria-label="Images" /> : null}
        </span>
        <span className={cn("mt-0.5 block text-muted", compact ? "line-clamp-2" : "line-clamp-3")}>{p.body || (p.media.length ? "(no text)" : "(empty draft)")}</span>
        <Badge tone={TONE[p.status]} className="mt-1">
          {SOCIAL_STATUS_LABELS[p.status]}
        </Badge>
      </Link>
    );
  };

  const dropProps = (day: Date) => {
    const k = dayKey(day);
    return canMove
      ? {
          onDragOver: (e: React.DragEvent) => {
            e.preventDefault();
            setOver(k);
          },
          onDragLeave: () => setOver((o) => (o === k ? null : o)),
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            setOver(null);
            const id = e.dataTransfer.getData("text/plain");
            if (id) move(id, day);
          },
        }
      : {};
  };

  const today = dayKey(new Date());
  const title = view === "month" ? monthTitle.format(anchorDate) : view === "week" ? `Week of ${dayTitle.format(startOfWeek(anchorDate))}` : `From ${dayTitle.format(anchorDate)}`;

  return (
    <div className={cn("space-y-3", pending && "opacity-70")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <ButtonLink href={nav(-1)} variant="secondary" size="icon" aria-label="Previous">
            <ChevronLeft />
          </ButtonLink>
          <ButtonLink href={`${base}?view=${view}`} variant="secondary" size="sm">
            Today
          </ButtonLink>
          <ButtonLink href={nav(1)} variant="secondary" size="icon" aria-label="Next">
            <ChevronRight />
          </ButtonLink>
          <h2 className="ml-2 text-sm font-semibold text-ink">{title}</h2>
        </div>
        <div className="flex rounded-lg border border-line p-0.5 text-xs" role="tablist" aria-label="View">
          {(["month", "week", "list"] as const).map((v) => (
            <Link key={v} role="tab" aria-selected={v === view} href={`${base}?view=${v}&date=${anchor}`} className={cn("rounded-md px-2.5 py-1 capitalize", v === view ? "bg-action text-on-action" : "text-muted hover:text-ink")}>
              {v}
            </Link>
          ))}
        </div>
      </div>

      {view === "list" ? (
        <ListView posts={posts.filter((p) => p.scheduledAt)} card={card} />
      ) : (
        <div className="overflow-x-auto">
          <div className="grid min-w-[44rem] grid-cols-7 gap-px overflow-hidden rounded-xl border border-line bg-line">
            {WEEKDAYS.map((d) => (
              <div key={d} className="bg-surface-muted px-2 py-1 text-xs font-medium text-muted">
                {d}
              </div>
            ))}
            {Array.from({ length: view === "month" ? 42 : 7 }, (_, i) => {
              const first = view === "month" ? startOfWeek(new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1)) : startOfWeek(anchorDate);
              const day = addDays(first, i);
              const k = dayKey(day);
              const inMonth = view === "week" || day.getMonth() === anchorDate.getMonth();
              const list = (byDay.get(k) ?? []).sort((a, b) => a.scheduledAt!.localeCompare(b.scheduledAt!));
              return (
                <div key={k} {...dropProps(day)} className={cn("bg-surface p-1", view === "month" ? "min-h-28" : "min-h-72", !inMonth && "bg-surface-muted/60", over === k && "ring-2 ring-brand ring-inset")}>
                  <div className={cn("mb-1 text-right text-xs", k === today ? "font-bold text-brand" : inMonth ? "text-muted" : "text-muted/60")}>{view === "week" ? dayTitle.format(day) : day.getDate()}</div>
                  <div className="space-y-1">{list.map((p) => card(p, view === "month"))}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {undated.length ? (
        <section aria-label="Drafts without a date" className="space-y-2">
          <h3 className="text-sm font-semibold text-ink">Drafts without a date {canMove ? <span className="font-normal text-muted">(drag one onto a day to plan it)</span> : null}</h3>
          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">{undated.map((p) => card(p, false))}</div>
        </section>
      ) : null}
      <p className="text-xs text-muted">Times are in your device&apos;s time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone}).{canMove ? " Drag a post to another day to move it." : ""}</p>
    </div>
  );
}

function ListView({ posts, card }: { posts: SocialPostItem[]; card: (p: SocialPostItem, compact?: boolean) => React.ReactNode }) {
  if (!posts.length) return <p className="rounded-xl border border-dashed border-line p-6 text-center text-sm text-muted">Nothing planned in these weeks.</p>;
  const groups = new Map<string, SocialPostItem[]>();
  for (const p of [...posts].sort((a, b) => a.scheduledAt!.localeCompare(b.scheduledAt!))) {
    const k = dayKey(new Date(p.scheduledAt!));
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  return (
    <div className="space-y-4">
      {[...groups].map(([k, list]) => (
        <section key={k}>
          <h3 className="mb-1 text-xs font-semibold text-muted uppercase">{dayTitle.format(new Date(`${k}T12:00:00`))}</h3>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{list.map((p) => card(p, false))}</div>
        </section>
      ))}
    </div>
  );
}
