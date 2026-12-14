import { listAccountPeople, listManualActions, MANUAL_ACTION_VIEWS, manualActionCounts, visibleModules, whatsappLink, type ManualActionView } from "@asr/core";
import { ArrowLeft, ListTodo, PhoneCall } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { ButtonLink, EmptyState, PageHeader } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser, requireModule } from "@/lib/session";
import { ManualActionList } from "./action-list";

export const metadata = { title: "Manual actions" };

const WHO = { all: "Everyone", mine: "Mine", unassigned: "Anyone (not given out)" } as const;
type Who = keyof typeof WHO;

/**
 * Manual actions (docs/AUTOMATIONS-MCP.md "Manual actions"; GHL's Manual Actions): calls, WhatsApp messages and emails
 * automations asked the team to do by hand, oldest first. Done or Skip lets the automation carry on.
 */
export default async function ManualActionsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ view?: string; who?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireModule(subAccountId, "contacts");
  const view: ManualActionView = sp.view && sp.view in MANUAL_ACTION_VIEWS ? (sp.view as ManualActionView) : "pending";
  const who: Who = sp.who && sp.who in WHO ? (sp.who as Who) : "all";
  const assignee = who === "mine" ? ctx.userId : who === "unassigned" ? "unassigned" : null;
  const { items, counts, people } = await asUser(async (tx) => ({
    items: await listManualActions(tx, subAccountId, { view, assignee }),
    counts: await manualActionCounts(tx, subAccountId, ctx.userId),
    people: await listAccountPeople(tx, ctx.agency.id, subAccountId),
  }));
  const modules = visibleModules(ctx.level, ctx.modules).map((m) => m.key);
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const when = (d: Date | null) => (d ? d.toLocaleString("en-IN", { timeZone: tz, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : null);
  const base = `/s/${subAccountId}/contacts/manual-actions`;
  const href = (v: ManualActionView, w: Who) => `${base}?view=${v}&who=${w}`;
  const chip = "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm";

  return (
    <>
      <PageHeader
        title="Manual actions"
        description="Calls, WhatsApp messages and emails your automations asked the team to do by hand. Each automation waits until it's marked done or skipped."
        actions={
          <>
            <ButtonLink href={`/s/${subAccountId}/contacts/tasks`} variant="ghost">
              <ListTodo /> Tasks
            </ButtonLink>
            <ButtonLink href={`/s/${subAccountId}/contacts`} variant="ghost">
              <ArrowLeft /> Contacts
            </ButtonLink>
          </>
        }
      />
      <div className="mb-3 flex flex-wrap gap-2" role="tablist" aria-label="Whose actions">
        {(Object.keys(WHO) as Who[]).map((w) => (
          <Link key={w} href={href(view, w)} role="tab" aria-selected={w === who} className={cn(chip, w === who ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink")}>
            {WHO[w]}
            <span className="text-xs tabular-nums opacity-80">{counts[w]}</span>
          </Link>
        ))}
      </div>
      <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="Which actions">
        {(Object.keys(MANUAL_ACTION_VIEWS) as ManualActionView[]).map((v) => (
          <Link key={v} href={href(v, who)} role="tab" aria-selected={v === view} className={cn(chip, v === view ? "border-brand bg-brand-soft text-brand" : "border-line text-muted hover:text-ink")}>
            {MANUAL_ACTION_VIEWS[v]}
          </Link>
        ))}
      </div>
      {items.length === 0 ? (
        <EmptyState icon={PhoneCall} title={view === "pending" ? "Nothing to do" : "Nothing here yet"}>
          {view === "pending" ? "Add a “Manual action” step to an automation: its calls and messages show up here for the team." : "Actions show here once someone deals with them."}
        </EmptyState>
      ) : (
        <ManualActionList
          subAccountId={subAccountId}
          people={people.map((p) => ({ value: p.userId, label: p.name }))}
          canAutomations={modules.includes("automations")}
          canConversations={modules.includes("conversations")}
          items={items.map((a) => ({ ...a, whatsapp: whatsappLink(a.phone), completedAt: when(a.completedAt), createdAt: when(a.createdAt)! }))}
        />
      )}
      {items.length >= 200 ? <p className="mt-4 text-sm text-muted">Showing the first 200.</p> : null}
    </>
  );
}
