import type { contactObjectRecords, listAppointments, listContactOpportunities, objectRecordChoices } from "@asr/core";
import { Boxes, Building2, CalendarDays, CheckSquare, KanbanSquare, Link2 } from "lucide-react";
import { AddTaskButton, TaskList } from "@/components/contact-tasks";
import { AppointmentList } from "@/components/appointment-list";
import { FormDialog } from "@/components/form-dialog";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { Badge, formatMoney, SelectField } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import type { ActionState } from "@/lib/actions";
import { linkRecordToContactAction } from "../objects/actions";
import { UnlinkButton } from "../objects/object-buttons";
import { CardLink } from "./access-cards";
import { BookFromRecord, NewDealButton } from "./linked-buttons";
import { LinkedCard } from "./record-shell";
import type { ComponentProps } from "react";

const STATUS_TONE = { open: "brand", won: "success", lost: "danger", abandoned: "neutral" } as const;
const STATUS_LABEL = { open: "Open", won: "Won", lost: "Lost", abandoned: "Abandoned" } as const;

type Deal = Awaited<ReturnType<typeof listContactOpportunities>>[number];

/** Deals: each with where it is in its pipeline (a segmented bar), its value and status. */
export function DealsCard({
  subAccountId,
  contactId,
  userId,
  name,
  deals,
  create,
}: {
  subAccountId: string;
  contactId: string;
  userId: string;
  name: string;
  deals: Deal[];
  /** "+" (Add deals): the action and the pipelines to pick from. */
  create: { action: (state: ActionState, form: FormData) => Promise<ActionState>; pipelines: ComponentProps<typeof NewDealButton>["pipelines"] } | null;
}) {
  const open = deals.filter((d) => d.status === "open");
  const openValue = open.reduce((sum, d) => sum + Number(d.value), 0);
  return (
    <LinkedCard
      id="deals"
      userId={userId}
      title="Deals"
      icon={<KanbanSquare />}
      meta={deals.length ? (open.length ? `${open.length} open · ${formatMoney(openValue, open[0]!.currency)}` : String(deals.length)) : undefined}
      actions={create && create.pipelines.length ? <NewDealButton action={create.action} contactId={contactId} name={name} pipelines={create.pipelines} /> : null}
    >
      {deals.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted">No deals yet.</p>
      ) : (
        <ul className="divide-y divide-line">
          {deals.map((d) => (
            <li data-click-row="" key={d.id} className="px-4 py-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <RowLink href={`/s/${subAccountId}/opportunities?deal=${d.id}`} className="block truncate font-medium text-ink hover:text-brand hover:underline">
                    {d.title}
                  </RowLink>
                  <p className="truncate text-xs text-muted">
                    {d.pipelineName} · {d.stageName}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <span className="font-semibold text-ink tabular-nums">{formatMoney(Number(d.value), d.currency)}</span>
                  <Badge tone={STATUS_TONE[d.status]}>{STATUS_LABEL[d.status] ?? d.status}</Badge>
                </div>
              </div>
              {d.stageCount > 0 ? (
                <div className="mt-2 flex gap-0.5" role="img" aria-label={`Stage ${d.stageNumber} of ${d.stageCount}`}>
                  {Array.from({ length: d.stageCount }, (_, i) => (
                    <span
                      key={i}
                      className={cn(
                        "h-1.5 flex-1 first:rounded-l-full last:rounded-r-full",
                        i < d.stageNumber ? (d.status === "lost" ? "bg-danger/60" : d.status === "won" ? "bg-success" : "bg-brand") : "bg-surface-muted ring-1 ring-line ring-inset",
                      )}
                    />
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <CardLink href={`/s/${subAccountId}/opportunities`}>Open pipeline</CardLink>
    </LinkedCard>
  );
}

type Appointment = Awaited<ReturnType<typeof listAppointments>>[number];

/** Appointments: what's coming up first, the past ones folded away underneath. */
export function AppointmentsCard({
  subAccountId,
  userId,
  appts,
  book,
}: {
  subAccountId: string;
  userId: string;
  appts: Appointment[];
  book: Omit<ComponentProps<typeof BookFromRecord>, "subAccountId"> | null;
}) {
  const now = Date.now();
  const upcoming = appts.filter((a) => a.startsAt.getTime() >= now && a.status !== "cancelled").sort((a, b) => +a.startsAt - +b.startsAt);
  const past = appts.filter((a) => !upcoming.includes(a)).sort((a, b) => +b.startsAt - +a.startsAt);
  return (
    <LinkedCard
      id="appointments"
      userId={userId}
      title="Appointments"
      icon={<CalendarDays />}
      meta={upcoming.length ? `${upcoming.length} upcoming` : appts.length ? String(appts.length) : undefined}
      actions={book ? <BookFromRecord subAccountId={subAccountId} {...book} /> : null}
    >
      {upcoming.length ? (
        <AppointmentList rows={upcoming} subAccountId={subAccountId} showContact={false} viewerId={userId} compact />
      ) : (
        <p className="px-4 py-3 text-sm text-muted">{past.length ? "Nothing booked ahead." : "No appointments yet."}</p>
      )}
      {past.length ? (
        <details className="group border-t border-line">
          <summary className="flex cursor-pointer list-none items-center gap-1 px-4 py-2.5 text-xs font-medium text-brand select-none hover:underline">
            {past.length} past appointment{past.length === 1 ? "" : "s"} <span className="transition-transform group-open:rotate-90">→</span>
          </summary>
          <AppointmentList rows={past} subAccountId={subAccountId} showContact={false} viewerId={userId} compact />
        </details>
      ) : null}
    </LinkedCard>
  );
}

/** Tasks: the shared task list (tick, edit, delete) with "+" for a new one. */
export function TasksCard({
  subAccountId,
  contactId,
  userId,
  tasks,
  people,
  tz,
}: {
  subAccountId: string;
  contactId: string;
  userId: string;
  tasks: ComponentProps<typeof TaskList>["tasks"];
  people: { value: string; label: string }[];
  tz: string;
}) {
  const open = tasks.filter((t) => t.status === "open");
  const overdue = open.filter((t) => t.dueAt && Date.parse(t.dueAt) < Date.now()).length;
  return (
    <LinkedCard
      id="tasks"
      userId={userId}
      title="Tasks"
      icon={<CheckSquare />}
      meta={open.length ? (overdue ? <span><span>{open.length} open · </span><span className="text-danger">{overdue} overdue</span></span> : `${open.length} open`) : undefined}
      actions={<AddTaskButton subAccountId={subAccountId} contactId={contactId} people={people} tz={tz} defaultAssignee={userId} iconOnly />}
    >
      <div className="px-4 py-3">
        <TaskList subAccountId={subAccountId} tasks={tasks} people={people} tz={tz} empty="No tasks yet." />
      </div>
    </LinkedCard>
  );
}

type RecordChoice = Awaited<ReturnType<typeof objectRecordChoices>>[number];

/** Linked records & company: the contact's company and the custom object records linked to them. */
export function RecordsCard({
  subAccountId,
  contactId,
  userId,
  company,
  records,
  choices,
  canEdit,
}: {
  subAccountId: string;
  contactId: string;
  userId: string;
  company: { id: string | null; name: string | null };
  records: Awaited<ReturnType<typeof contactObjectRecords>>;
  choices: RecordChoice[];
  canEdit: boolean;
}) {
  const groups: [string, RecordChoice[]][] = [];
  for (const r of choices) {
    const last = groups.at(-1);
    if (last?.[0] === r.pluralName) last[1].push(r);
    else groups.push([r.pluralName, [r]]);
  }
  const count = records.length + (company.name ? 1 : 0);
  return (
    <LinkedCard
      id="records"
      userId={userId}
      title="Linked records & company"
      icon={<Link2 />}
      meta={count ? String(count) : undefined}
      defaultOpen={count > 0}
      actions={
        canEdit && choices.length ? (
          <FormDialog trigger="Link" triggerVariant="ghost" triggerSize="sm" plusIcon={false} title="Link a record" action={linkRecordToContactAction.bind(null, subAccountId, contactId)} submitLabel="Link" successMessage="Record linked.">
            <SelectField label="Record" name="recordId" required defaultValue="">
              <option value="" disabled>
                Pick a record
              </option>
              {groups.map(([group, list]) => (
                <optgroup key={group} label={group}>
                  {list.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </SelectField>
          </FormDialog>
        ) : null
      }
    >
      {count === 0 ? (
        <p className="px-4 py-3 text-sm text-muted">No company or linked records yet.</p>
      ) : (
        <ul className="divide-y divide-line text-sm">
          {company.name ? (
            <li data-click-row="" className="flex items-center gap-2 px-4 py-2.5">
              <Building2 className="size-4 shrink-0 text-muted" />
              {company.id ? (
                <RowLink href={`/s/${subAccountId}/contacts/companies/${company.id}`} className="truncate font-medium text-ink hover:text-brand hover:underline">
                  {company.name}
                </RowLink>
              ) : (
                <span className="truncate font-medium text-ink">{company.name}</span>
              )}
              <span className="shrink-0 text-xs text-muted">Company</span>
            </li>
          ) : null}
          {records.map((r) => (
            <li data-click-row="" key={r.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <Boxes className="size-4 shrink-0 text-muted" />
                <RowLink href={`/s/${subAccountId}/contacts/objects/${r.objectId}/${r.id}`} className="truncate font-medium text-ink hover:text-brand hover:underline">
                  {r.name}
                </RowLink>
                <span className="shrink-0 text-xs text-muted">{r.objectName}</span>
              </div>
              {canEdit ? <UnlinkButton subAccountId={subAccountId} recordId={r.id} contactId={contactId} label={`Unlink ${r.name}`} /> : null}
            </li>
          ))}
        </ul>
      )}
    </LinkedCard>
  );
}
