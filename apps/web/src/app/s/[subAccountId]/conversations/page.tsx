import { canManage, canRequestPayment, canSendEmail, CONVERSATION_CHANNELS, isConversationChannel, oneByOne, getConversation, getConversationAi, getEmailSignature, listChannels, listConversations, listHostCandidates, listShareLinks, listSnippets, shareLinksForContact, listTemplates, listWhatsAppQrNumbers, templateChoice } from "@asr/core";
import type { UserTx } from "@asr/db";
import { MessageSquareText, MessagesSquare, Settings2, Star, TextQuote } from "lucide-react";
import Link from "next/link";
import { ButtonLink, EmptyState, PageHeader } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { listTime } from "@/lib/zone-time";
import { ConversationBulkBar } from "./bulk-bar";
import { BULK_FORM_ID } from "./bulk-form";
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

export default async function ConversationsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ c?: string; f?: string; q?: string; ch?: string }> }) {
  const { subAccountId } = await params;
  const { c, f = "open", q, ch: chParam } = await searchParams;
  const filter = FILTERS.some((x) => x.key === f) ? (f as "open") : "open";
  const ch = isConversationChannel(chParam) ? chParam : undefined;
  const openId = c && /^[0-9a-f-]{36}$/i.test(c) ? c : null;
  // Started while the access check runs (RLS applies): the list, and the open thread with its pickers.
  const listLoad = startLoading(
    asUser((tx, user) =>
      oneByOne(
        () => listConversations(tx, subAccountId, { status: filter, q, userId: user.sub, channel: ch }),
        // A QR channel counts once a phone has been linked (it may be reconnecting).
        () => sendableChannels(tx, subAccountId),
        // Bulk "Assign to" (docs/CONVERSATIONS.md "Bulk actions").
        async () => (await listHostCandidates(tx, subAccountId)).map((m) => ({ userId: m.userId, name: m.name })),
      ),
    ),
  );
  const loadThread = (tx: UserTx) =>
    oneByOne(
      () => (openId ? getConversation(tx, subAccountId, openId) : Promise.resolve(null)),
      async () => (await listTemplates(tx, subAccountId, { approvedOnly: true })).map(templateChoice),
      async () => (await listHostCandidates(tx, subAccountId)).map((m) => ({ userId: m.userId, name: m.name })),
      async () => (await listSnippets(tx, subAccountId)).map((s) => ({ id: s.id, name: s.name })),
      async () =>
        (await listWhatsAppQrNumbers(tx, subAccountId)).map((n) => ({
          id: n.id,
          label: [n.ownerName ?? "Shared line", n.phone].filter(Boolean).join(" · ") + (n.isDefault ? " (default)" : ""),
          phone: n.phone,
          linked: n.status === "connected",
        })),
      async () => {
        const ai = await getConversationAi(tx, subAccountId);
        return ai.enabled ? (ai.channels as string[]) : [];
      },
      () => listShareLinks(tx, subAccountId),
      () => getEmailSignature(tx),
      () => canRequestPayment(tx, subAccountId),
    );
  const threadLoad = startLoading(c ? asUser(loadThread) : Promise.resolve([null, [], [], [], [], [], [], null, false] as unknown as Awaited<ReturnType<typeof loadThread>>));
  const ctx = await requireModule(subAccountId, "conversations");
  const timezone = ctx.subAccount.timezone || "Asia/Kolkata";
  const [[list, channels, people], [thread, templates, team, snippets, qrNumbers, aiChannels, shareLinks, signature, payable]] = await Promise.all([listLoad(), threadLoad()]);
  const origin = await requestOrigin();
  const base = `/s/${subAccountId}/conversations`;
  const href = (extra: Record<string, string | undefined>) => {
    const p = new URLSearchParams(Object.entries({ f: filter, ch, q, c, ...extra }).filter(([, v]) => v) as [string, string][]);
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
            {ch ? <input type="hidden" name="ch" value={ch} /> : null}
            <input name="q" defaultValue={q} placeholder="Search name, phone, message…" aria-label="Search conversations" className="h-9 w-full rounded-lg border border-line bg-surface-muted px-3 text-sm outline-none focus:border-brand" />
          </form>
          <nav className="flex flex-wrap gap-0.5 border-b border-line px-2 py-2 text-sm">
            {FILTERS.map((x) => (
              <Link key={x.key} href={href({ f: x.key, c: undefined })} className={cn("rounded-md px-2 py-1", filter === x.key ? "bg-brand/10 font-medium text-brand" : "text-muted hover:text-ink")}>
                {x.label}
              </Link>
            ))}
          </nav>
          {/* docs/CONVERSATIONS.md "Filter by channel": combines with the filters above and the search. */}
          <nav className="flex flex-wrap gap-0.5 border-b border-line px-2 py-1.5 text-xs" aria-label="Channel" data-channel-filter="">
            {([["", "All channels"], ...Object.entries(CONVERSATION_CHANNELS).map(([k, v]) => [k, v.label])] as [string, string][]).map(([k, label]) => (
              <Link key={k || "all"} href={href({ ch: k || undefined, c: undefined })} className={cn("rounded-md px-2 py-1", (ch ?? "") === k ? "bg-brand/10 font-medium text-brand" : "text-muted hover:text-ink")}>
                {label}
              </Link>
            ))}
          </nav>
          {list.length ? <ConversationBulkBar subAccountId={subAccountId} team={people} meId={ctx.userId} /> : null}
          <ul className="flex-1 overflow-y-auto">
            {list.length === 0 ? <li className="p-6 text-center text-sm text-muted">Nothing here.</li> : null}
            {list.map((row) => (
              <li key={row.id} className={cn("flex items-start border-b border-line hover:bg-surface-muted", row.id === thread?.id && "bg-brand/5")}>
                <input type="checkbox" name="ids" value={row.id} form={BULK_FORM_ID} aria-label={`Select ${row.name}`} className="mt-4 ml-4 shrink-0" />
                <Link href={href({ c: row.id })} className="block min-w-0 flex-1 py-3 pr-4 pl-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={cn("flex min-w-0 items-center gap-1 text-sm text-ink", row.unreadCount > 0 && "font-semibold")}>
                      <span className="truncate">{row.name}</span>
                      {row.starred ? <Star className="size-3 shrink-0 fill-amber-400 text-amber-400" aria-label="Starred" /> : null}
                    </span>
                    <span className="shrink-0 text-xs text-muted">{listTime(row.lastMessageAt, timezone)}</span>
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
            <Thread key={thread.id} subAccountId={subAccountId} conversation={thread} channels={channels} templates={templates} team={team} snippets={snippets} links={shareLinksForContact(shareLinks, thread.contactId).map((l) => ({ kind: l.kind, name: l.name, url: `${origin}${l.path}` }))} signature={signature} meId={ctx.userId} timezone={timezone} canManage={canManage(ctx.level)} qrNumbers={qrNumbers} aiChannels={aiChannels} canRequestPayment={payable} backHref={href({ c: undefined })} />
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
