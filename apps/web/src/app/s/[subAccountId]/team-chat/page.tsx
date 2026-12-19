import { ensureCommClientConversation, getCallAvailability, getCommConversation, getCommThread, listCallbacks, listCallLog, listCommCards, listCommClientDms, listCommMessages, openCommClientDm, pickCommTopic, UserFacingError } from "@asr/core";
import { ArrowLeft, MessagesSquare } from "lucide-react";
import { notFound } from "next/navigation";
import { CallLog } from "@/components/comm-calls/call-log";
import { ClientCallExtensions } from "@/components/comm-calls/chat-extensions";
import { ChatPane } from "@/components/comm-hub/chat-pane";
import { ClientDmList } from "@/components/comm-hub/client-dms";
import { CommHubExtras } from "@/components/comm-hub/hub-extras";
import { IntentLink as Link } from "@/components/intent-link";
import { cn } from "@/components/ui";
import { DropdownItem } from "@/components/ui/overlay";
import { asUser, requireSubAccount } from "@/lib/session";

export const metadata = { title: "Team Chat" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The client's Team Chat (docs/COMM-HUB.md): the same conversation the agency sees in its Client Hub, from the client's
 * side. Everyone on the account can open it (even during the onboarding lock); what they may do (post, make topics)
 * comes from the database, and operator-only things (moves, system notes) never reach them. The agency's own team sees
 * the same client view here (no move notes, no topic or move controls); they manage the chat in the Client Hub.
 */
export default async function TeamChatPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ topic?: string; thread?: string; view?: string; dm?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireSubAccount(subAccountId);
  const base = `/s/${subAccountId}/team-chat`;
  if (sp.view === "calls") {
    // The calls they were on (docs/COMM-HUB.md "Calls, callbacks and voice notes"), with Call back to their manager.
    const { entries, availability, dmUnread } = await asUser(async (tx) => ({ entries: await listCallLog(tx, subAccountId), availability: await getCallAvailability(tx, subAccountId), dmUnread: unreadOf(await listCommClientDms(tx, subAccountId)) }));
    const manager = availability?.enabled && availability.canCall ? (availability.manager?.name ?? "your Account Manager") : null;
    return (
      <div data-wide className="-mx-4 -my-6 flex h-[calc(100dvh-3.5rem)] min-h-[28rem] flex-col bg-surface sm:-mx-6 lg:-mx-8 lg:-my-8 lg:h-dvh">
        <header className="border-b border-line px-3 py-2 sm:px-4">
          <h2 className="font-semibold text-ink">Team Chat</h2>
          <p className="text-xs text-muted">{`You and the ${ctx.agency.name} team`}</p>
        </header>
        <ChatTabs base={base} tab="calls" dmUnread={dmUnread} />
        <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
          <CallLog entries={entries} me={ctx.userId} subAccountId={subAccountId} side="client" managerName={manager} />
        </div>
      </div>
    );
  }
  if (sp.view === "messages") {
    // Private messages with one person on the agency's team (docs/COMM-HUB.md "Direct messages with clients").
    const people = await asUser((tx) => listCommClientDms(tx, subAccountId));
    return (
      <div data-wide className="-mx-4 -my-6 flex h-[calc(100dvh-3.5rem)] min-h-[28rem] flex-col bg-surface sm:-mx-6 lg:-mx-8 lg:-my-8 lg:h-dvh">
        <header className="border-b border-line px-3 py-2 sm:px-4">
          <h2 className="font-semibold text-ink">Team Chat</h2>
          <p className="text-xs text-muted">Private messages: only you and the person you message see them.</p>
        </header>
        <ChatTabs base={base} tab="messages" dmUnread={unreadOf(people)} />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ClientDmList base={base} me={ctx.userId} people={people} />
        </div>
      </div>
    );
  }
  const dm = sp.dm && UUID.test(sp.dm) ? sp.dm : null;
  const data = await asUser(async (tx) => {
    const id = dm ? await openCommClientDm(tx, subAccountId, dm) : await ensureCommClientConversation(tx, subAccountId);
    const found = await getCommConversation(tx, id);
    if (!found) return null;
    const conversation = { ...found, isOperator: false, canManageTopics: false };
    const topic = pickCommTopic(conversation, sp.topic)!;
    const viewer = { isOperator: false };
    const page = await listCommMessages(tx, topic.id, viewer);
    const threadId = sp.thread && UUID.test(sp.thread) ? sp.thread : null;
    const thread = threadId ? await getCommThread(tx, threadId, viewer) : null;
    // Calls, callbacks and voice notes (docs/COMM-HUB.md "Calls, callbacks and voice notes").
    const [availability, callbacks] = [await getCallAvailability(tx, subAccountId), await listCallbacks(tx, id)];
    const dmUnread = dm ? 0 : unreadOf(await listCommClientDms(tx, subAccountId));
    return { conversation, topicId: topic.id, ...page, threadId: thread ? threadId : null, thread, availability, callbacks, dmUnread, cards: await listCommCards(tx, id, { clientView: true }) };
  }).catch((error) => {
    // Not someone they can message (or no longer on the team): no such chat.
    if (dm && error instanceof UserFacingError) return null;
    throw error;
  });
  if (!data) notFound();
  if (dm) {
    return (
      <div data-wide className="-mx-4 -my-6 flex h-[calc(100dvh-3.5rem)] min-h-[28rem] flex-col bg-surface sm:-mx-6 lg:-mx-8 lg:-my-8 lg:h-dvh">
        <ClientCallExtensions subAccountId={subAccountId} conversationId={data.conversation.id} me={ctx.userId} timeZone={data.conversation.timeZone} initialAvailability={data.availability} initialCallbacks={data.callbacks}>
        <CommHubExtras>
        <ChatPane
          agencyId={ctx.agency.id}
          me={ctx.userId}
          initial={{ ...data, now: new Date(Date.now() - 5_000).toISOString() }}
          clientView
          title={data.conversation.name}
          subtitle="Only the two of you see this"
          back={
            <Link href={`${base}?view=messages`} className="-ml-1 rounded-lg p-2 text-muted hover:bg-surface-muted hover:text-ink" aria-label="All messages">
              <ArrowLeft className="size-4" />
            </Link>
          }
        />
        </CommHubExtras>
        </ClientCallExtensions>
      </div>
    );
  }
  return (
    <div data-wide className="-mx-4 -my-6 flex h-[calc(100dvh-3.5rem)] min-h-[28rem] flex-col bg-surface sm:-mx-6 lg:-mx-8 lg:-my-8 lg:h-dvh">
      <ClientCallExtensions subAccountId={subAccountId} conversationId={data.conversation.id} me={ctx.userId} timeZone={data.conversation.timeZone} initialAvailability={data.availability} initialCallbacks={data.callbacks}>
      <CommHubExtras>
      <ChatPane
        agencyId={ctx.agency.id}
        me={ctx.userId}
        initial={{ ...data, now: new Date(Date.now() - 5_000).toISOString() }}
        clientView
        title="Team Chat"
        subtitle={`You and the ${ctx.agency.name} team`}
        tabs={<ChatTabs base={base} tab="chat" dmUnread={data.dmUnread} />}
        menu={
          ctx.agencyMember ? (
            <DropdownItem asChild>
              <Link href={`/agency/${ctx.agency.id}/chat?c=${subAccountId}`}><MessagesSquare /> Open in Client Hub</Link>
            </DropdownItem>
          ) : null
        }
      />
      </CommHubExtras>
      </ClientCallExtensions>
    </div>
  );
}

const unreadOf = (people: { unread: number }[]) => people.reduce((n, p) => n + p.unread, 0);

function ChatTabs({ base, tab, dmUnread = 0 }: { base: string; tab: "chat" | "messages" | "calls"; dmUnread?: number }) {
  const tabs = [
    { key: "chat", label: "Chat", href: base },
    { key: "messages", label: "Messages", href: `${base}?view=messages`, badge: dmUnread },
    { key: "calls", label: "Calls", href: `${base}?view=calls` },
  ];
  return (
    <nav aria-label="Team Chat" className="no-scrollbar flex gap-4 overflow-x-auto border-b border-line px-4 text-sm font-medium">
      {tabs.map((t) => (
        <Link key={t.key} href={t.href} aria-current={t.key === tab ? "page" : undefined} className={cn("shrink-0 border-b-2 py-2 whitespace-nowrap", t.key === tab ? "border-brand text-ink" : "border-transparent text-muted hover:text-ink")}>
          {t.label}
          {"badge" in t && t.badge ? <span className="ml-1.5 rounded-full bg-brand px-1.5 text-[11px] leading-5 font-semibold text-on-brand" aria-label={`${t.badge} unread`} data-messages-unread>{t.badge > 99 ? "99+" : t.badge}</span> : null}
        </Link>
      ))}
    </nav>
  );
}
