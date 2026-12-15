import { CalendarPlus, Clock, Mail, Phone, Star, Users } from "lucide-react";
import type { ReactNode } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Avatar, formatMoney } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { zoneTime } from "@/lib/zone-time";
import { LifecyclePill } from "./lifecycle-pill";
import { CopyButton } from "./record-shell";
import type { ContactLifecycle } from "@asr/core/contact-lifecycle";

const chip = "inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium";

/**
 * The contact page's header card (docs/CONTACTS.md "Contact page"): who they are, how to reach them, their tags and
 * any status that stops messages, the owner, the quick actions and the glance strip.
 */
export function RecordHeader({
  name,
  subline,
  lifecycle,
  leadScore,
  email,
  phone,
  lastContacted,
  sourceLine,
  tags,
  status,
  owner,
  actions,
  glance,
}: {
  name: string;
  subline: ReactNode;
  lifecycle: ContactLifecycle | null;
  leadScore: number;
  email: string | null;
  phone: string | null;
  lastContacted: string | null;
  sourceLine: string;
  /** The tag chips with "+ Tag". */
  tags: ReactNode;
  /** DND, Messages blocked, Portal blocked, WhatsApp group. */
  status: ReactNode;
  owner: ReactNode;
  actions: ReactNode;
  glance: ReactNode;
}) {
  return (
    <section className="mb-4 rounded-2xl border border-line bg-surface p-4 shadow-xs sm:p-5" data-testid="contact-header">
      <div className="grid items-start gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:max-2xl:[grid-template-areas:'id_owner'_'actions_actions'] 2xl:[grid-template-areas:'id_owner'_'id_actions']">
        <div className="flex min-w-0 items-start gap-4 sm:[grid-area:id]">
          <Avatar name={name} size="xl" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="min-w-0 truncate text-xl font-semibold tracking-tight text-ink sm:text-2xl">{name}</h1>
              <LifecyclePill lifecycle={lifecycle} />
              <span className={cn(chip, "border border-line bg-surface-muted text-ink")} title="Lead score" aria-label={`Lead score ${leadScore}`}>
                <Star className="size-3 text-warning" aria-hidden /> {leadScore}
              </span>
            </div>
            {subline ? <p className="mt-0.5 truncate text-sm text-muted" data-testid="record-subline">{subline}</p> : null}
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              {email ? (
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Mail className="size-3.5 shrink-0" />
                  <a href={`mailto:${email}`} className="truncate hover:text-ink">
                    {email}
                  </a>
                  <CopyButton text={email} label="Copy email" />
                </span>
              ) : null}
              {phone ? (
                <span className="inline-flex items-center gap-1.5">
                  <Phone className="size-3.5 shrink-0" />
                  <a href={`tel:${phone.replace(/\s/g, "")}`} className="hover:text-ink">
                    {phone}
                  </a>
                  <CopyButton text={phone} label="Copy phone" />
                </span>
              ) : null}
              {lastContacted ? (
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="size-3.5 shrink-0" /> Last contacted {lastContacted}
                </span>
              ) : null}
              <span className="inline-flex items-center gap-1.5">
                <CalendarPlus className="size-3.5 shrink-0" /> {sourceLine}
              </span>
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {status}
              {tags}
            </div>
          </div>
        </div>
        <div className="flex items-center justify-between gap-3 sm:justify-end sm:[grid-area:owner]">{owner}</div>
        <div className="mt-1 max-lg:hidden sm:[grid-area:actions] 2xl:mt-0 2xl:self-end 2xl:[&>*]:justify-end">{actions}</div>
      </div>
      {glance}
    </section>
  );
}

/** A status chip in the header: amber for Do not disturb, red for blocked, green for a WhatsApp group that's on. */
export function StatusChip({ tone, children }: { tone: "warning" | "danger" | "success" | "neutral"; children: ReactNode }) {
  const tones = {
    warning: "bg-warning/12 text-warning",
    danger: "bg-danger/10 text-danger",
    success: "bg-success/12 text-success",
    neutral: "bg-surface-muted text-muted",
  } as const;
  return <span className={cn(chip, tones[tone])}>{children}</span>;
}

/** The WhatsApp group chip, with "Turn off" when it's on. */
export function WhatsAppGroupChip({ on, turnOff }: { on: boolean; turnOff: ((state: import("@/lib/actions").ActionState) => Promise<import("@/lib/actions").ActionState>) | null }) {
  return (
    <span className="inline-flex items-center gap-1">
      <StatusChip tone={on ? "success" : "neutral"}>
        <Users className="size-3" /> WhatsApp group {on ? "on" : "off"}
      </StatusChip>
      {on && turnOff ? (
        <ConfirmDialog
          trigger="Turn off"
          triggerClassName="h-6 px-1.5 text-xs"
          title="Turn this group off?"
          description="Nothing more is sent to the group or recorded from it, and its automations stop sending. The contact and its conversation stay. Turn it on again from the number's Groups."
          action={turnOff}
          confirmLabel="Turn off"
        />
      ) : null}
    </span>
  );
}

export type GlanceData = {
  ltv: { amount: number; currency: string } | null;
  openDeals: { count: number; value: number; currency: string } | null;
  /** null: none booked; undefined: no Calendars module. */
  nextAppointment?: Date | null;
  tasks: { open: number; overdue: number } | null;
  courseProgress: number | null;
  payments: { failed: number; active: number } | null;
};

/**
 * The glance strip under the header: lifetime value, open deals, next appointment, open tasks, course progress and
 * payments. A cell whose module is off isn't shown (its value is null then).
 */
export function GlanceStrip({ data, tz }: { data: GlanceData; tz: string }) {
  const cells: { key: string; label: string; value: ReactNode; tone?: "warning" }[] = [];
  if (data.ltv) cells.push({ key: "ltv", label: "Lifetime value", value: formatMoney(data.ltv.amount / 100, data.ltv.currency) });
  if (data.openDeals)
    cells.push({
      key: "deals",
      label: "Open deals",
      value: data.openDeals.count ? `${data.openDeals.count} · ${formatMoney(data.openDeals.value, data.openDeals.currency)}` : "None",
    });
  if (data.nextAppointment !== undefined)
    cells.push({
      key: "next",
      label: "Next appointment",
      value: data.nextAppointment ? zoneTime(data.nextAppointment, tz, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "None booked",
    });
  if (data.tasks)
    cells.push({
      key: "tasks",
      label: "Open tasks",
      value: data.tasks.open ? (
        <>
          {data.tasks.open}
          {data.tasks.overdue ? <span className="text-danger"> · {data.tasks.overdue} overdue</span> : null}
        </>
      ) : (
        "None"
      ),
    });
  if (data.courseProgress !== null) cells.push({ key: "course", label: "Course progress", value: `${data.courseProgress}%` });
  if (data.payments)
    cells.push({
      key: "payments",
      label: "Payments",
      value: data.payments.failed ? `${data.payments.failed} failed charge${data.payments.failed === 1 ? "" : "s"}` : data.payments.active ? `${data.payments.active} active plan${data.payments.active === 1 ? "" : "s"}` : "No issues",
      tone: data.payments.failed ? "warning" : undefined,
    });
  if (!cells.length) return null;
  return (
    <div className="mt-4 overflow-hidden rounded-xl border border-line">
      <dl className="-m-px flex flex-wrap" data-testid="contact-glance">
        {cells.map((c) => (
          <div key={c.key} data-glance={c.key} className="min-w-0 flex-[1_1_9rem] border-t border-l border-line px-3.5 py-3">
            <dt className="truncate text-[11px] font-semibold tracking-wide text-muted uppercase">{c.label}</dt>
            <dd className={cn("mt-1 truncate text-[15px] font-semibold text-ink tabular-nums", c.tone === "warning" && "text-warning")}>{c.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** The glance strip's placeholder while the linked records load (the header and About don't wait for them). */
export function GlanceSkeleton() {
  return (
    <div className="mt-4 overflow-hidden rounded-xl border border-line" aria-hidden>
      <div className="-m-px flex flex-wrap">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="h-[66px] flex-[1_1_9rem] border-t border-l border-line px-3.5 py-3">
            <div className="h-2.5 w-20 animate-pulse rounded bg-surface-muted" />
            <div className="mt-2.5 h-3.5 w-16 animate-pulse rounded bg-surface-muted" />
          </div>
        ))}
      </div>
    </div>
  );
}
