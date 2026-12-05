import { canManage, canSendEmail, getConversation, listChannels, listConversations, listHostCandidates, listSnippets, listTemplates, listWhatsAppQrNumbers, templateChoice } from "@asr/core";
import type { UserTx } from "@asr/db";
import { MessageSquareText, MessagesSquare, Settings2, Star, TextQuote } from "lucide-react";
import Link from "next/link";
import { ButtonLink, EmptyState, PageHeader } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser, requireModule } from "@/lib/session";
import { AutoRefresh, Thread } from "./thread";

export const metadata = { title: "Conversations" };

const FILTERS = [
  { key: "open", label: "Open" },
  { key: "mine", label: "Mine" },
  { key: "unassigned", label: "Unassigned" },
  { key: "unread", label: "Unread" },
  { key: "starred", label: "Starred" },
  { key: "closed", label: "Closed" },
] as const;

function when(d: Date) {
  const sameDay = new Date().toDateString() === d.toDateString();
  return new Intl.DateTimeFormat("en-IN", sameDay ? { hour: "numeric", minute: "2-digit" } : { day: "numeric", month: "short" }).format(d);
}

const qrUsable = (ch: { address: string; settings: unknown }) => {
  const status = (ch.settings as { status?: string } | null)?.status;
  return status === "connected" || (status === "connecting" && ch.address.startsWith("+"));
};

/** The "Send as" choices: connected channels, plus email when built-in email is on (it has no channel row). */
async function sendableChannels(tx: UserTx, subAccountId: string): Promise<string[]> {
  const all = await listChannels(tx, subAccountId);
  const kinds: string[] = all.filter((ch) => ch.kind !== "whatsapp_qr" || qrUsable(ch)).map((ch) => ch.kind);
  const email = await canSendEmail(tx, subAccountId, all);
  return email ? [...new Set([...kinds, "email"])] : kinds.filter((k) => k !== "email");
}

export default async function ConversationsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ c?: string; f?: string; q?: string }> }) {
  const { subAccountId } = await params;
  const { c, f = "open", q } = await searchParams;
  const ctx = await requireModule(subAccountId, "conversations");
  const filter = FILTERS.some((x) => x.key === f) ? (f as "open") : "open";
  const { list, thread, channels, templates, team, snippets, qrNumbers } = await asUser(async (tx) => ({
    list: await listConversations(tx, subAccountId, { status: filter, q, userId: ctx.userId }),
    thread: c && /^[0-9a-f-]{36}$/i.test(c) ? await getConversation(tx, subAccountId, c) : null,
    // A QR channel counts once a phone has been linked (it may be reconnecting).
    channels: await sendableChannels(tx, subAccountId),
    templates: c ? (await listTemplates(tx, subAccountId, { approvedOnly: true })).map(templateChoice) : [],
    team: c ? (await listHostCandidates(tx, subAccountId)).map((m) => ({ userId: m.userId, name: m.name })) : [],
    snippets: c ? (await listSnippets(tx, subAccountId)).map((s) => ({ id: s.id, name: s.name })) : [],
    qrNumbers: c
      ? (await listWhatsAppQrNumbers(tx, subAccountId)).map((n) => ({
          id: n.id,
          label: [n.ownerName ?? "Shared line", n.phone].filter(Boolean).join(" · ") + (n.isDefault ? " (default)" : ""),
          phone: n.phone,
          linked: n.status === "connected",
        }))
      : [],
  }));
  const base = `/s/${subAccountId}/conversations`;
  const href = (extra: Record<string, string | undefined>) => {
    const p = new URLSearchParams(Object.entries({ f: filter, q, c, ...extra }).filter(([, v]) => v) as [string, string][]);
    return `${base}?${p}`;
  };

  return (
    <>
      <AutoRefresh every={thread?.messages.filter((m) => m.channel !== "note").at(-1)?.channel === "chat" ? 5_000 : 15_000} />
      <PageHeader
        title="Conversations"
        description="Every email, WhatsApp message and team note with a contact, in one thread."
        actions={<div className="flex flex-wrap gap-2"><ButtonLink href={`${base}/snippets`} variant="secondary" size="sm"><TextQuote /> Snippets</ButtonLink><ButtonLink href={`${base}/templates`} variant="secondary" size="sm"><MessageSquareText /> Templates</ButtonLink><ButtonLink href={`${base}/channels`} variant="secondary" size="sm"><Settings2 /> Channels</ButtonLink></div>}
      />
      <div className="grid min-h-[70vh] overflow-hidden rounded-xl border border-line bg-surface lg:grid-cols-[340px_minmax(0,1fr)]">
        <aside className={cn("flex flex-col border-line lg:border-r", thread && "hidden lg:flex")}>
          <form action={base} className="border-b border-line p-3">
            <input type="hidden" name="f" value={filter} />
            <input name="q" defaultValue={q} placeholder="Search name, phone, message…" aria-label="Search conversations" className="h-9 w-full rounded-lg border border-line bg-surface-muted px-3 text-sm outline-none focus:border-brand" />
          </form>
          <nav className="flex flex-wrap gap-0.5 border-b border-line px-2 py-2 text-sm">
            {FILTERS.map((x) => (
              <Link key={x.key} href={href({ f: x.key, c: undefined })} className={cn("rounded-md px-2 py-1", filter === x.key ? "bg-brand/10 font-medium text-brand" : "text-muted hover:text-ink")}>
                {x.label}
              </Link>
            ))}
          </nav>
          <ul className="flex-1 overflow-y-auto">
            {list.length === 0 ? <li className="p-6 text-center text-sm text-muted">Nothing here.</li> : null}
            {list.map((row) => (
              <li key={row.id}>
                <Link href={href({ c: row.id })} className={cn("block border-b border-line px-4 py-3 hover:bg-surface-muted", row.id === thread?.id && "bg-brand/5")}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={cn("flex min-w-0 items-center gap-1 text-sm text-ink", row.unreadCount > 0 && "font-semibold")}>
                      <span className="truncate">{row.name}</span>
                      {row.starred ? <Star className="size-3 shrink-0 fill-amber-400 text-amber-400" aria-label="Starred" /> : null}
                    </span>
                    <span className="shrink-0 text-xs text-muted">{when(row.lastMessageAt)}</span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2">
                    <span className="truncate text-xs text-muted">{row.lastMessagePreview ?? "No messages yet"}</span>
                    {row.unreadCount > 0 ? <span className="ml-auto rounded-full bg-brand px-1.5 text-[11px] font-semibold text-white">{row.unreadCount}</span> : null}
                  </div>
                  {row.assignedName ? <p className="mt-0.5 truncate text-[11px] text-muted">{row.assignedUserId === ctx.userId ? "Assigned to you" : `Assigned to ${row.assignedName}`}</p> : null}
                </Link>
              </li>
            ))}
          </ul>
        </aside>
        <section className={cn("flex min-w-0 flex-col", !thread && "hidden lg:flex")}>
          {thread ? (
            <Thread key={thread.id} subAccountId={subAccountId} conversation={thread} channels={channels} templates={templates} team={team} snippets={snippets} meId={ctx.userId} timezone={ctx.subAccount.timezone || "Asia/Kolkata"} canManage={canManage(ctx.level)} qrNumbers={qrNumbers} backHref={href({ c: undefined })} />
          ) : (
            <div className="m-auto p-8">
              <EmptyState icon={MessagesSquare} title={list.length ? "Pick a conversation" : "No conversations yet"}>
                {channels.length ? "New WhatsApp messages appear here. Start one from a contact with “Message”." : "Connect email or WhatsApp under Channels to start messaging."}
              </EmptyState>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
