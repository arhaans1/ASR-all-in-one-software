import { listSupportNotifications, listSupportStaff, listSupportThreads, supportInboxCounts, type SupportStatus } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { markNotificationsReadAction } from "@/app/support/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { AppShell } from "@/components/shell/app-shell";
import { formatWhen, TicketList } from "@/components/support/tickets";
import { Card, EmptyState, Input, PageHeader, Select, cn } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { asSupportStaff } from "@/lib/session";

export const metadata = { title: "Support inbox" };

const TABS: { key: string; label: string }[] = [
  { key: "open", label: "Open" },
  { key: "pending", label: "Waiting on customer" },
  { key: "solved", label: "Solved" },
  { key: "bot", label: "With the assistant" },
  { key: "all", label: "All" },
];
const NOTICE: Record<string, string> = { new_ticket: "New ticket", handoff: "Chat needs a person", customer_reply: "Customer replied", assigned: "Assigned to you" };

/** Super admin: agencies' support tickets and chats (docs/SUPPORT.md), with status tabs, assignment filter, search and notices. */
export default async function SupportInboxPage({ searchParams }: { searchParams: Promise<{ status?: string; assigned?: string; q?: string }> }) {
  const sp = await searchParams;
  const tab = TABS.some((t) => t.key === sp.status) ? sp.status! : "open";
  const assigned = sp.assigned ?? "";
  const q = (sp.q ?? "").trim().slice(0, 200);
  const data = await asSupportStaff(async (tx, user) => ({
    threads: await listSupportThreads(tx, user.sub, { desk: "asr", status: tab === "all" ? undefined : (tab as SupportStatus), assigned: assigned || undefined, query: q, limit: 200 }),
    counts: await supportInboxCounts(tx, user.sub),
    notices: await listSupportNotifications(tx, user.sub),
    staff: await listSupportStaff(tx),
  }));
  const href = (o: { status?: string; assigned?: string }) => {
    const p = new URLSearchParams();
    const s = o.status ?? tab;
    const a = o.assigned ?? assigned;
    if (s !== "open") p.set("status", s);
    if (a) p.set("assigned", a);
    if (q) p.set("q", q);
    return `/admin/support${p.size ? `?${p}` : ""}`;
  };
  const count = (k: string) => (k === "open" ? data.counts.open : k === "pending" ? data.counts.pending : null);
  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Support" }} currentHref="/admin/support">
      <PageHeader
        title="Support inbox"
        description={`${data.counts.mine} assigned to you · ${data.counts.unassigned} open and unassigned`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href="/admin/help" className={buttonClass("secondary")}>
              Help articles
            </Link>
            <Link href="/admin/support/staff" className={buttonClass("secondary")}>
              Support team
            </Link>
            <Link href="/admin/support/ai" className={buttonClass("secondary")}>
              Help chat AI
            </Link>
          </div>
        }
      />
      {data.notices.length ? (
        <Card className="mb-4 p-4" data-notices>
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-sm font-medium text-ink">Notifications ({data.notices.length})</h2>
            <ActionForm action={markNotificationsReadAction}>
              <SubmitButton variant="ghost" size="sm">
                Mark all read
              </SubmitButton>
            </ActionForm>
          </div>
          <ul className="space-y-1 text-sm">
            {data.notices.slice(0, 8).map((n) => (
              <li key={n.id}>
                <Link href={`/admin/support/${n.threadId}`} className="text-ink hover:underline">
                  {NOTICE[n.kind] ?? "Update"}: #{n.number} {n.subject}
                </Link>
                <span className="ml-2 text-xs text-muted">{formatWhen(n.createdAt)}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <nav className="flex flex-wrap gap-1" aria-label="Status">
          {TABS.map((t) => (
            <Link key={t.key} href={href({ status: t.key })} className={cn("rounded-lg px-3 py-1.5 text-sm", tab === t.key ? "bg-surface-muted font-medium text-ink" : "text-muted hover:text-ink")}>
              {t.label}
              {count(t.key) !== null ? <span className="ml-1 text-xs text-muted">{count(t.key)}</span> : null}
            </Link>
          ))}
        </nav>
        <form method="get" action="/admin/support" className="flex flex-wrap items-center gap-2">
          {tab !== "open" ? <input type="hidden" name="status" value={tab} /> : null}
          <Select name="assigned" defaultValue={assigned} aria-label="Assigned to" className="w-auto min-w-36 max-w-52">
            <option value="">Anyone</option>
            <option value="me">Me</option>
            <option value="none">Nobody</option>
            {data.staff.map((s) => (
              <option key={s.userId} value={s.userId}>
                {s.name}
              </option>
            ))}
          </Select>
          <Input name="q" type="search" defaultValue={q} placeholder="Subject or #number" aria-label="Search tickets" className="w-full sm:w-56" />
          <button type="submit" className={buttonClass("secondary")}>
            Filter
          </button>
        </form>
      </div>
      <TicketList threads={data.threads} base="/admin/support" viewer="staff" showPlace empty={<EmptyState title="Nothing here">No tickets match.</EmptyState>} />
    </AppShell>
  );
}
