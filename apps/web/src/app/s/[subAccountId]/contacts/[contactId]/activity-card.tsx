import { ACTIVITY_KINDS, type ActivityItem, type ActivityKind } from "@asr/core";
import { CalendarDays, CircleDollarSign, ClipboardList, FileText, KanbanSquare, ListChecks, MessageSquareText, Phone, StickyNote, Workflow } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Card, CardBody, CardHeader } from "@/components/ui";
import { zoneTime } from "@/lib/zone-time";

const ICONS: Record<ActivityKind, typeof Phone> = {
  message: MessageSquareText,
  call: Phone,
  note: StickyNote,
  task: ListChecks,
  appointment: CalendarDays,
  deal: KanbanSquare,
  payment: CircleDollarSign,
  form: FileText,
  automation: Workflow,
};

/** Everything that happened with the contact, newest first (docs/CONTACTS.md "Activity"). Filter chips are plain links. */
export function ActivityCard({
  subAccountId,
  contactId,
  items,
  kind,
  tz,
}: {
  subAccountId: string;
  contactId: string;
  items: ActivityItem[];
  kind: ActivityKind | null;
  tz: string;
}) {
  const base = `/s/${subAccountId}/contacts/${contactId}`;
  const chip = (k: ActivityKind | null, label: string) => (
    <Link
      key={k ?? "all"}
      href={k ? `${base}?activity=${k}#activity` : `${base}#activity`}
      scroll={false}
      aria-current={kind === k ? "true" : undefined}
      className={`rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${kind === k ? "bg-action text-on-action ring-action" : "text-muted ring-line hover:text-ink"}`}
    >
      {label}
    </Link>
  );
  return (
    <Card data-activity="">
      <div id="activity" className="scroll-mt-20" />
      <CardHeader title="Activity" description="Messages, calls, notes, tasks, appointments, deals, payments, forms and automations, newest first." />
      <CardBody>
        <nav aria-label="Show activity" className="mb-4 flex flex-wrap gap-1.5">
          {chip(null, "Everything")}
          {(Object.keys(ACTIVITY_KINDS) as ActivityKind[]).map((k) => chip(k, ACTIVITY_KINDS[k]))}
        </nav>
        {items.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-muted">
            <ClipboardList className="size-4" /> Nothing here yet.
          </p>
        ) : (
          <ol className="space-y-4">
            {items.map((it) => {
              const Icon = ICONS[it.kind];
              const title = it.href ? (
                <Link href={`/s/${subAccountId}${it.href}`} className="font-medium text-ink hover:underline">
                  {it.title}
                </Link>
              ) : (
                <span className="font-medium text-ink">{it.title}</span>
              );
              return (
                <li key={it.id} className="flex gap-3" data-activity-item={it.kind}>
                  <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-surface-muted text-muted">
                    <Icon className="size-3.5" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="break-words">{title}</p>
                    {it.startsAt ? <p className="text-xs text-muted">For {zoneTime(it.startsAt, tz)}</p> : null}
                    {it.detail ? <p className="mt-0.5 line-clamp-2 break-words text-muted">{it.detail}</p> : null}
                    <p className="mt-0.5 text-xs text-muted">
                      {zoneTime(it.at, tz)}
                      {it.by ? ` · ${it.by}` : ""}
                    </p>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </CardBody>
    </Card>
  );
}
