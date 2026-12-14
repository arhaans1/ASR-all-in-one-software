import { canManage, canRequestPayment, listPaymentAccounts, canSendEmail, CONVERSATION_CHANNELS, isConversationChannel, oneByOne, getConversation, getConversationAi, getEmailSignature, listChannels, listConversations, listHostCandidates, listShareLinks, listSnippets, shareLinksForContact, listTemplates, listWhatsAppQrNumbers, templateChoice } from "@asr/core";
import type { UserTx } from "@asr/db";
import { Ban, Globe, Mail, MessageCircle, MessageSquareText, MessagesSquare, Search, Settings2, Share2, Star, TextQuote, type LucideIcon } from "lucide-react";
import { Avatar } from "./avatar";
import { IntentLink as Link } from "@/components/intent-link";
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

const FILTER_ICON: Record<string, LucideIcon> = { email: Mail, whatsapp: MessageCircle, chat: Globe, social: Share2 };
/** Short chip text so every channel fits on one line (the full name stays the link's accessible name). */
const FILTER_SHORT: Record<string, string> = { "": "All", email: "Email", whatsapp: "WhatsApp", chat: "Chat", social: "Social" };
// The 360px list fits all five chips on one line.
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
      // Without a gateway the invoice can't be paid online (bank details only); "Request payment" says so.
      async () => (await listPaymentAccounts(tx, subAccountId).catch(() => [])).length > 0,
    );
  const threadLoad = startLoading(c ? asUser(loadThread) : Promise.resolve([null, [], [], [], [], [], [], null, false, false] as unknown as Awaited<ReturnType<typeof loadThread>>));
  const ctx = await requireModule(subAccountId, "conversations");
  const timezone = ctx.subAccount.timezone || "Asia/Kolkata";
  const canSend = ctx.level === "platform_admin" || ctx.permissions.includes("conversations.send");
  const [[list, channels, people], [thread, templates, team, snippets, qrNumbers, aiChannels, shareLinks, signature, payable, payOnline]] = await Promise.all([listLoad(), threadLoad()]);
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
        actions={<div className="flex flex-wrap gap-2"><ButtonLink href={`${base}/snippets`} variant="secondary" size="sm"><TextQuote /> Snippets</ButtonLink><ButtonLink href={`${base}/templates`} variant="secondary" size="sm"><MessageSquareText /> Templates</ButtonLink><ButtonLink href={`${base}/blocked`} variant="secondary" size="sm"><Ban /> Blocked</ButtonLink><ButtonLink href={`${base}/channels`} variant="secondary" size="sm"><Settings2 /> Channels</ButtonLink></div>}
      />
      {/* A fixed-height inbox on large screens: the list and the thread scroll on their own and the reply box stays in view. */}
      <div className="grid min-h-[70vh] overflow-hidden rounded-xl border border-line bg-surface shadow-xs lg:h-[calc(100dvh-12rem)] lg:min-h-[540px] lg:grid-cols-[360px_minmax(0,1fr)]">
        <aside className={cn("flex min-h-0 flex-col border-line lg:border-r", thread && "hidden lg:flex")}>
          <div className="space-y-2.5 border-b border-line p-3">
            <form action={base} className="relative">
              <input type="hidden" name="f" value={filter} />
              {ch ? <input type="hidden" name="ch" value={ch} /> : null}
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <input name="q" defaultValue={q} placeholder="Search name, phone, message…" aria-label="Search conversations" className="h-9 w-full rounded-lg border border-line bg-surface-muted pr-3 pl-8 text-sm outline-none focus:border-brand focus:bg-surface" />
            </form>
            {/* docs/CONVERSATIONS.md "Filter by channel": combines with the filters below and the search. */}
            <nav className="-mx-1 flex gap-1 overflow-x-auto px-1 text-xs" aria-label="Channel" data-channel-filter="">
              {([["", "All channels"], ...Object.entries(CONVERSATION_CHANNELS).map(([k, v]) => [k, v.label])] as [string, string][]).map(([k, label]) => {
                const Icon = FILTER_ICON[k];
                const on = (ch ?? "") === k;
                return (
                  <Link key={k || "all"} href={href({ ch: k || undefined, c: undefined })} aria-label={label} title={label} aria-current={on ? "true" : undefined} className={cn("inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-1 whitespace-nowrap transition-colors", on ? "border-brand/30 bg-brand/10 font-medium text-brand" : "border-line text-muted hover:border-ink/20 hover:text-ink")}>
                    {Icon ? <Icon className="size-3" aria-hidden /> : null}
                    {FILTER_SHORT[k] ?? label}
                  </Link>
                );
              })}
            </nav>
          </div>
          <nav className="flex justify-between gap-2 overflow-x-auto border-b border-line px-3 text-[13px]" aria-label="Status">
            {FILTERS.map((x) => (
              <Link key={x.key} href={href({ f: x.key, c: undefined })} aria-current={filter === x.key ? "page" : undefined} className={cn("-mb-px shrink-0 border-b-2 py-2 whitespace-nowrap transition-colors", filter === x.key ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink")}>
                {x.label}
              </Link>
            ))}
          </nav>
          {list.length ? <ConversationBulkBar subAccountId={subAccountId} team={people} meId={ctx.userId} canDelete={canSend} /> : null}
          <ul className="min-h-0 flex-1 overflow-y-auto">
            {list.length === 0 ? <li className="p-8 text-center text-sm text-muted">{q ? `No conversations match “${q}”.` : "Nothing here."}</li> : null}
            {list.map((row) => (
              <li key={row.id} className={cn("group relative flex items-start border-b border-line/70 transition-colors hover:bg-surface-muted", row.id === thread?.id && "bg-brand/5 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-brand")}>
                <input type="checkbox" name="ids" value={row.id} form={BULK_FORM_ID} aria-label={`Select ${row.name}`} className="mt-5 ml-3 shrink-0" />
                <Link href={href({ c: row.id })} className="flex min-w-0 flex-1 gap-3 py-3 pr-4 pl-2.5">
                  <Avatar name={row.name} channel={row.lastChannel} className="mt-0.5" />
                  <span className="block min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={cn("flex min-w-0 items-center gap-1 text-sm text-ink", row.unreadCount > 0 && "font-semibold")}>
                        <span className="truncate">{row.name}</span>
                        {row.starred ? <Star className="size-3 shrink-0 fill-amber-400 text-amber-400" aria-label="Starred" /> : null}
                      </span>
                      <span className={cn("shrink-0 text-[11px]", row.unreadCount > 0 ? "font-medium text-brand" : "text-muted")}>{listTime(row.lastMessageAt, timezone)}</span>
                    </span>
                    <span className="mt-0.5 flex items-center gap-2">
                      <span className={cn("truncate text-xs", row.unreadCount > 0 ? "text-ink" : "text-muted")}>{row.lastMessagePreview ?? "No messages yet"}</span>
                      {row.unreadCount > 0 ? <span className="ml-auto min-w-5 rounded-full bg-brand px-1.5 text-center text-[11px] font-semibold text-on-brand">{row.unreadCount}</span> : null}
                    </span>
                    {row.assignedName ? <span className="mt-1 block truncate text-[11px] text-muted">{row.assignedUserId === ctx.userId ? "Assigned to you" : `Assigned to ${row.assignedName}`}</span> : null}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </aside>
        <section className={cn("flex min-h-0 min-w-0 flex-col", !thread && "hidden lg:flex")}>
          {thread ? (
            <Thread key={thread.id} subAccountId={subAccountId} conversation={thread} channels={channels} templates={templates} team={team} snippets={snippets} links={shareLinksForContact(shareLinks, thread.contactId, thread).map((l) => ({ kind: l.kind, name: l.name, url: `${origin}${l.path}` }))} signature={signature} meId={ctx.userId} timezone={timezone} canManage={canManage(ctx.level)} canDelete={canSend} qrNumbers={qrNumbers} aiChannels={aiChannels} canRequestPayment={payable} paymentOnline={payOnline} backHref={href({ c: undefined })} />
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
