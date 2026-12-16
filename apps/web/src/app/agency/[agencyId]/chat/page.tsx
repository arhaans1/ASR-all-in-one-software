import { getTeamChat, listTeamChats, listTeamNotes } from "@asr/core";
import { MessagesSquare } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { cn, EmptyState, PageHeader } from "@/components/ui";
import { asUser, requireAgencySection } from "@/lib/session";
import { TeamChatThread, TeamNotes } from "./panels";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

export const metadata = { title: "Team chat" };
const WHEN = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export default async function TeamChatPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<{ c?: string; tab?: string }> }) {
  const { agencyId } = await params;
  const { c, tab } = await searchParams;
  const ctx = await requireAgencySection(agencyId, "chat");
  const threads = await asUser((tx) => listTeamChats(tx, agencyId, ctx.userId));
  const current = threads.find((t) => t.subAccountId === c) ?? null;
  const showNotes = tab === "notes";
  const data = current
    ? await asUser(async (tx) => (showNotes ? { notes: await listTeamNotes(tx, current.subAccountId), messages: [] } : { notes: [], messages: await getTeamChat(tx, current.subAccountId) }))
    : null;
  const base = `/agency/${agencyId}/chat`;
  return (
    <>
      <PageHeader title="Team chat" description="Your team's own space for each client: chat and quick notes. Clients never see this." />
      <div className="grid min-h-[60vh] overflow-hidden rounded-xl border border-line bg-surface lg:grid-cols-[300px_minmax(0,1fr)]">
        <nav className={cn("border-b border-line lg:border-r lg:border-b-0", current && "hidden lg:block")} aria-label="Client accounts">
          {threads.map((t) => (
            <Link key={t.subAccountId} href={`${base}?c=${t.subAccountId}${showNotes ? "&tab=notes" : ""}`} aria-current={t.subAccountId === current?.subAccountId ? "page" : undefined} className={cn("block border-b border-line px-4 py-3 hover:bg-surface-muted", t.subAccountId === current?.subAccountId && "bg-surface-muted")}>
              <span className="flex items-center justify-between gap-2">
                <span className="truncate font-medium text-ink">{t.name}</span>
                {t.unread ? <span className="rounded-full bg-brand px-1.5 text-xs font-semibold text-on-brand">{t.unread}</span> : t.lastAt ? <span className="shrink-0 text-xs text-subtle">{WHEN.format(new Date(t.lastAt))}</span> : null}
              </span>
              <span className="block truncate text-xs text-muted">{t.lastMessage ?? "No messages yet"}</span>
            </Link>
          ))}
        </nav>
        {current && data ? (
          <section className="flex min-h-0 flex-col">
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
              <div className="flex items-center gap-2">
                <Link href={base} className="text-sm text-muted hover:text-ink lg:hidden">← Clients</Link>
                <h2 className="font-semibold text-ink">{current.name}</h2>
              </div>
              <nav className="inline-flex rounded-lg bg-surface-muted p-1 text-sm font-medium">
                <Link href={`${base}?c=${current.subAccountId}`} className={cn("rounded-md px-3 py-1", !showNotes ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}>Chat</Link>
                <Link href={`${base}?c=${current.subAccountId}&tab=notes`} className={cn("rounded-md px-3 py-1", showNotes ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}>Quick notes</Link>
              </nav>
            </header>
            {showNotes ? (
              <TeamNotes key={current.subAccountId} agencyId={agencyId} subAccountId={current.subAccountId} notes={data.notes.map((n) => ({ ...n, updatedAt: n.updatedAt.toISOString() }))} />
            ) : (
              <TeamChatThread key={current.subAccountId} agencyId={agencyId} subAccountId={current.subAccountId} me={ctx.userId} unread={current.unread} messages={data.messages.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() }))} />
            )}
          </section>
        ) : (
          <div className="hidden items-center justify-center p-8 lg:flex">
            <EmptyState icon={MessagesSquare} title="Pick a client">Chat with your team about a client, or keep quick notes (logins, preferences, links).</EmptyState>
          </div>
        )}
      </div>
    </>
  );
}
