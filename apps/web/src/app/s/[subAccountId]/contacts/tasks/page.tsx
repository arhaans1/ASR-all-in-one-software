import { listAccountPeople, listTasks, TASK_VIEWS, taskCounts, type TaskView } from "@asr/core";
import { ArrowLeft, ListTodo, PhoneCall } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { TaskList } from "@/components/contact-tasks";
import { ButtonLink, Card, CardBody, EmptyState, PageHeader } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser, requireModule } from "@/lib/session";

export const metadata = { title: "Tasks" };

const WHO = { mine: "Mine", all: "Everyone", unassigned: "Unassigned" } as const;
type Who = keyof typeof WHO;

/** Every task in the account, by due date, with views (overdue, today, …) and a Mine / Everyone / Unassigned filter. */
export default async function TasksPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ view?: string; who?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireModule(subAccountId, "contacts");
  const view: TaskView = sp.view && sp.view in TASK_VIEWS ? (sp.view as TaskView) : "open";
  const who: Who = sp.who && sp.who in WHO ? (sp.who as Who) : "mine";
  const assignee = who === "mine" ? ctx.userId : who === "unassigned" ? "unassigned" : null;
  const { tasks, counts, people } = await asUser(async (tx) => ({
    tasks: await listTasks(tx, subAccountId, { view, assignee }),
    counts: await taskCounts(tx, subAccountId, { assignee }),
    people: await listAccountPeople(tx, ctx.agency.id, subAccountId),
  }));
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const base = `/s/${subAccountId}/contacts/tasks`;
  const href = (v: TaskView, w: Who) => `${base}?view=${v}&who=${w}`;
  const chip = "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm";

  return (
    <>
      <PageHeader
        title="Tasks"
        description="Follow-ups on your contacts. Add them from a contact's page, or let an automation create them."
        actions={
          <>
            <ButtonLink href={`/s/${subAccountId}/contacts/manual-actions`} variant="ghost">
              <PhoneCall /> Manual actions
            </ButtonLink>
            <ButtonLink href={`/s/${subAccountId}/contacts`} variant="ghost">
              <ArrowLeft /> Contacts
            </ButtonLink>
          </>
        }
      />
      <div className="mb-3 flex flex-wrap gap-2" role="tablist" aria-label="Whose tasks">
        {(Object.keys(WHO) as Who[]).map((w) => (
          <Link key={w} href={href(view, w)} role="tab" aria-selected={w === who} className={cn(chip, w === who ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink")}>
            {WHO[w]}
          </Link>
        ))}
      </div>
      <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Which tasks">
        {(Object.keys(TASK_VIEWS) as TaskView[]).map((v) => (
          <Link key={v} href={href(v, who)} role="tab" aria-selected={v === view} className={cn(chip, v === view ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink", v === "overdue" && counts.overdue > 0 && v !== view && "text-danger")}>
            {TASK_VIEWS[v]}
            {v !== "done" ? <span className="text-xs tabular-nums opacity-80">{counts[v]}</span> : null}
          </Link>
        ))}
      </div>
      {tasks.length === 0 ? (
        <EmptyState icon={ListTodo} title={view === "done" ? "Nothing finished yet" : "Nothing to do here"}>
          {who === "mine" ? "Tasks given to you show here." : "Tasks show here once someone adds one on a contact."}
        </EmptyState>
      ) : (
        <Card>
          <CardBody>
            <TaskList
              subAccountId={subAccountId}
              tasks={tasks.map((t) => ({ ...t, dueAt: t.dueAt?.toISOString() ?? null, completedAt: t.completedAt?.toISOString() ?? null }))}
              people={people.map((p) => ({ value: p.userId, label: p.name }))}
              tz={tz}
              showContact
              empty="Nothing here."
            />
          </CardBody>
        </Card>
      )}
      {tasks.length >= 200 ? <p className="mt-4 text-sm text-muted">Showing the first 200.</p> : null}
    </>
  );
}
