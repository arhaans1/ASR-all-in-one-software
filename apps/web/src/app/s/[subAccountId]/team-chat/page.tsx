import { agencyChatOff, commClientUnread, ensureCommClientConversation, getCallAvailability, getVoiceAgentCard, getCommConversation, getCommThread, getMyTeam, getWorkspaceTeam, listCallbacks, listCallLog, listCommCards, listCommClientDms, listCommMessages, listWorkspaceCalls, openCommClientDm, openMyTeamDm, pickCommTopic, supportCanOpen, UserFacingError } from "@asr/core";
import { myTeamHref } from "@asr/core/comm-hub-client";
import { ArrowLeft, Lock, MessagesSquare } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { CallLog } from "@/components/comm-calls/call-log";
import { ClientCallExtensions, InternalCallExtensions } from "@/components/comm-calls/chat-extensions";
import { MyTeamMenu, WorkspaceCallLog } from "@/components/comm-calls/workspace-team";
import { ChatPane } from "@/components/comm-hub/chat-pane";
import { ClientDmList } from "@/components/comm-hub/client-dms";
import { ChannelSettings, MyTeamRail, TeamChatTabs } from "@/components/comm-hub/my-team";
import { CommPresence } from "@/components/comm-hub/presence";
import { CommHubExtras } from "@/components/comm-hub/hub-extras";
import { IntentLink as Link } from "@/components/intent-link";
import { ChatScreen } from "@/components/shell/chat-screen";
import { cn } from "@/components/ui";
import { DropdownItem } from "@/components/ui/overlay";
import { accountHome } from "@/lib/account-home";
import { asUser, requireSubAccount } from "@/lib/session";

export const metadata = { title: "Team Chat" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The client's Team Chat (docs/COMM-HUB.md): the same conversation the agency sees in its Client Hub, from the client's
 * side. Everyone on the account can open it (even during the onboarding lock); what they may do (post, make topics)
 * comes from the database, and operator-only things (moves, system notes) never reach them. The agency's own team sees
 * the same client view here (no move notes, no topic or move controls); they manage the chat in the Client Hub.
 *
 * The account's own people have two tabs on top: Agency (everything above, at the addresses it always had, so it's what
 * opens by default) and My team (`?tab=team`, their own private chats; docs/COMM-HUB.md "My team"). The agency's team
 * sees no tabs, and `?tab=team` is a 404 for them: the database gives them nothing of My team. The same goes for everyone
 * on an internal workspace (`sub_accounts.kind = 'internal'`), the agency's own: just the one Team Chat (`Workspace`).
 *
 * A self-managed account (docs/COMM-HUB.md "Self-managed accounts") has no chat with the agency: Team Chat is My team
 * alone, and every other address here goes there. The agency's team has no chat here, so it goes to the account's Dashboard.
 */
export default async function TeamChatPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ topic?: string; thread?: string; view?: string; dm?: string; tab?: string; channel?: string; with?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireSubAccount(subAccountId);
  const base = `/s/${subAccountId}/team-chat`;
  if (sp.tab !== "team" && ctx.subAccount.kind === "internal") return <Workspace subAccountId={subAccountId} agencyId={ctx.agency.id} me={ctx.userId} agencyTeam={!!ctx.agencyTeam} sp={sp} />;
  const alone = agencyChatOff(ctx.subAccount);
  if (sp.tab === "team") return <MyTeam subAccountId={subAccountId} agencyId={ctx.agency.id} me={ctx.userId} sp={sp} alone={alone ? ctx.agency.name : null} />;
  // Whoever has no My team here either (an owner visit, "Log in as") gets that tab's 404.
  if (alone) redirect(ctx.agencyTeam ? accountHome(subAccountId) : myTeamHref(subAccountId));
  // The two tabs, for a client account's own people only (not on an internal workspace).
  const own = ctx.agencyTeam ? null : await asUser(async (tx) => ((await getMyTeam(tx, subAccountId)) ? await commClientUnread(tx, subAccountId) : null));
  const areas = own ? <TeamChatTabs subAccountId={subAccountId} me={ctx.userId} tab="agency" unread={own} /> : null;
  if (sp.view === "calls") {
    // The calls they were on (docs/COMM-HUB.md "Calls, callbacks and voice notes"), with Call back.
    const { entries, availability, dmUnread } = await asUser(async (tx) => ({ entries: await listCallLog(tx, subAccountId), availability: await getCallAvailability(tx, subAccountId), dmUnread: unreadOf(await listCommClientDms(tx, subAccountId)) }));
    return (
      <ChatScreen wide className={SCREEN}>
        <CommPresence me={ctx.userId} agencyId={ctx.agency.id} />
        {areas}
        <header className="border-b border-line px-3 py-2 sm:px-4">
          <h2 className="font-semibold text-ink">Team Chat</h2>
          <p className="text-xs text-muted">{`You and the ${ctx.agency.name} team`}</p>
        </header>
        <ChatTabs base={base} tab="calls" dmUnread={dmUnread} />
        <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
          <CallLog entries={entries} me={ctx.userId} subAccountId={subAccountId} side="client" people={availability?.people} />
        </div>
      </ChatScreen>
    );
  }
  if (sp.view === "messages") {
    // Private messages with one person on the agency's team (docs/COMM-HUB.md "Direct messages with clients").
    const people = await asUser((tx) => listCommClientDms(tx, subAccountId));
    return (
      <ChatScreen wide className={SCREEN}>
        <CommPresence me={ctx.userId} agencyId={ctx.agency.id} />
        {areas}
        <header className="border-b border-line px-3 py-2 sm:px-4">
          <h2 className="font-semibold text-ink">Team Chat</h2>
          <p className="text-xs text-muted">Private messages: only you and the person you message see them.</p>
        </header>
        <ChatTabs base={base} tab="messages" dmUnread={unreadOf(people)} />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ClientDmList base={base} me={ctx.userId} people={people} />
        </div>
      </ChatScreen>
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
    const [availability, callbacks, agent] = [await getCallAvailability(tx, subAccountId), await listCallbacks(tx, id), dm ? null : await getVoiceAgentCard(tx, subAccountId)];
    const dmUnread = dm ? 0 : unreadOf(await listCommClientDms(tx, subAccountId));
    return { conversation, topicId: topic.id, ...page, threadId: thread ? threadId : null, thread, availability, callbacks, agent, dmUnread, cards: await listCommCards(tx, id, { clientView: true }) };
  }).catch((error) => {
    // Not someone they can message (or no longer on the team): no such chat.
    if (dm && error instanceof UserFacingError) return null;
    throw error;
  });
  if (!data) notFound();
  if (dm) {
    return (
      <ChatScreen wide className={SCREEN}>
        <CommPresence me={ctx.userId} agencyId={ctx.agency.id} />
        {areas}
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
      </ChatScreen>
    );
  }
  return (
    <ChatScreen wide className={SCREEN}>
      <CommPresence me={ctx.userId} agencyId={ctx.agency.id} />
        {areas}
      <ClientCallExtensions subAccountId={subAccountId} conversationId={data.conversation.id} me={ctx.userId} timeZone={data.conversation.timeZone} initialAvailability={data.availability} initialCallbacks={data.callbacks} agent={data.agent}>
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
          ctx.agencyTeam ? (
            <DropdownItem asChild>
              <Link href={`/agency/${ctx.agency.id}/chat?c=${subAccountId}`}><MessagesSquare /> Open in Client Hub</Link>
            </DropdownItem>
          ) : null
        }
      />
      </CommHubExtras>
      </ClientCallExtensions>
    </ChatScreen>
  );
}

/**
 * An internal workspace's Team Chat (docs/COMM-HUB.md "Internal workspaces"): the same Chat, Messages and Calls, for the
 * people added to the workspace. "My Team" in the header lists them; there's no Account Manager, no agency / client
 * split, and calls are between the team: 1:1, group calls and huddles.
 */
async function Workspace({ subAccountId, agencyId, me, agencyTeam, sp }: { subAccountId: string; agencyId: string; me: string; agencyTeam: boolean; sp: { topic?: string; thread?: string; view?: string; dm?: string } }) {
  const base = `/s/${subAccountId}/team-chat`;
  const view = sp.view === "calls" || sp.view === "messages" ? sp.view : null;
  const dm = !view && sp.dm && UUID.test(sp.dm) ? sp.dm : null;
  const data = await asUser(async (tx) => {
    const main = await ensureCommClientConversation(tx, subAccountId);
    const team = await getWorkspaceTeam(tx, subAccountId);
    const people = await listCommClientDms(tx, subAccountId);
    if (view) return { main, team, people, calls: view === "calls" ? await listWorkspaceCalls(tx, subAccountId) : [], chat: null };
    const found = await getCommConversation(tx, dm ? await openCommClientDm(tx, subAccountId, dm) : main);
    if (!found) return null;
    const conversation = { ...found, isOperator: false, canManageTopics: false };
    const topic = pickCommTopic(conversation, sp.topic)!;
    const viewer = { isOperator: false };
    const page = await listCommMessages(tx, topic.id, viewer);
    const threadId = sp.thread && UUID.test(sp.thread) ? sp.thread : null;
    const thread = threadId ? await getCommThread(tx, threadId, viewer) : null;
    return { main, team, people, calls: [], chat: { conversation, topicId: topic.id, ...page, threadId: thread ? threadId : null, thread, cards: await listCommCards(tx, conversation.id, { clientView: true }) } };
  }).catch((error) => {
    // Not someone they can message: no such chat.
    if (dm && error instanceof UserFacingError) return null;
    throw error;
  });
  if (!data) notFound();
  const { team, people, chat } = data;
  const menu = team ? <MyTeamMenu agencyId={agencyId} subAccountId={subAccountId} conversationId={data.main} me={me} initial={team} /> : null;
  const tabs = <ChatTabs base={base} tab={view ?? "chat"} dmUnread={unreadOf(people)} />;
  if (!chat) {
    return (
      <ChatScreen wide className={SCREEN}>
        <CommPresence me={me} agencyId={agencyId} />
        <header className="flex items-center gap-2 border-b border-line px-3 py-2 sm:px-4">
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold text-ink">Team Chat</h2>
            <p className="truncate text-xs text-muted">{view === "calls" ? "Your calls and huddles with the team" : "Private messages: only you and the person you message see them."}</p>
          </div>
          {menu}
        </header>
        {tabs}
        <div className={cn("min-h-0 flex-1 overflow-y-auto", view === "calls" && "p-3 sm:p-4")}>
          {view === "calls" ? <WorkspaceCallLog entries={data.calls} me={me} subAccountId={subAccountId} team={team} /> : <ClientDmList base={base} me={me} people={people} />}
        </div>
      </ChatScreen>
    );
  }
  const conv = chat.conversation;
  // Someone who isn't on the team (any more) can be written back to, not called.
  const callable = conv.otherUserId && team?.on && team.people.some((p) => p.id === conv.otherUserId) ? conv.otherUserId : null;
  return (
    <ChatScreen wide className={SCREEN}>
      <CommPresence me={me} agencyId={agencyId} />
      <InternalCallExtensions key={conv.id} workspace agencyId={agencyId} subAccountId={subAccountId} conversationId={conv.id} kind={conv.kind} title={dm ? conv.name : "Team Chat"} me={me} otherUserId={callable} archived={!team?.on}>
        <CommHubExtras>
          <ChatPane
            key={conv.id}
            agencyId={agencyId}
            me={me}
            initial={{ ...chat, now: new Date(Date.now() - 5_000).toISOString() }}
            clientView
            title={dm ? conv.name : "Team Chat"}
            subtitle={dm ? "Only the two of you see this" : "Everyone on your team"}
            team={menu}
            tabs={dm ? undefined : tabs}
            back={
              dm ? (
                <Link href={`${base}?view=messages`} className="-ml-1 rounded-lg p-2 text-muted hover:bg-surface-muted hover:text-ink" aria-label="All messages">
                  <ArrowLeft className="size-4" />
                </Link>
              ) : undefined
            }
            menu={
              agencyTeam && !dm ? (
                <DropdownItem asChild>
                  <Link href={`/agency/${agencyId}/chat?c=${subAccountId}`}><MessagesSquare /> Open in Client Hub</Link>
                </DropdownItem>
              ) : null
            }
          />
        </CommHubExtras>
      </InternalCallExtensions>
    </ChatScreen>
  );
}

/**
 * My team: the list, and the open channel or direct message beside it (below lg, instead of it). `alone`: the agency's
 * name on a self-managed account, where this is all of Team Chat: no tabs, and a way to Support instead.
 */
async function MyTeam({ subAccountId, agencyId, me, alone, sp }: { subAccountId: string; agencyId: string; me: string; alone: string | null; sp: { topic?: string; thread?: string; channel?: string; with?: string } }) {
  const pick = (v: string | undefined) => (v && UUID.test(v) ? v : null);
  const [channel, other] = [pick(sp.channel), pick(sp.with)];
  const data = await asUser(async (tx) => {
    const first = await getMyTeam(tx, subAccountId);
    if (!first) return null;
    const unread = await commClientUnread(tx, subAccountId);
    const support = alone ? await supportCanOpen(tx, agencyId, subAccountId) : false;
    if (!channel && !other) return { team: first, unread, support, chat: null };
    const id = channel ?? (await openMyTeamDm(tx, subAccountId, other!));
    const conversation = await getCommConversation(tx, id);
    if (!conversation || conversation.subAccountId !== subAccountId || conversation.kind !== (channel ? "account_group" : "account_dm")) return null;
    const topic = pickCommTopic(conversation, sp.topic)!;
    const viewer = { isOperator: conversation.isOperator };
    const page = await listCommMessages(tx, topic.id, viewer);
    const threadId = pick(sp.thread);
    const thread = threadId ? await getCommThread(tx, threadId, viewer) : null;
    // A direct message opened for the first time now has a chat: the list marks it.
    const team = channel || first.teammates.some((p) => p.conversation_id === id) ? first : ((await getMyTeam(tx, subAccountId)) ?? first);
    return { team, unread, support, chat: { conversation, topicId: topic.id, ...page, threadId: thread ? threadId : null, thread } };
  }).catch((error) => {
    // Not a channel or person of theirs: no such chat.
    if (error instanceof UserFacingError) return null;
    throw error;
  });
  if (!data) notFound();
  const { team, unread, support, chat } = data;
  const conv = chat?.conversation;
  return (
    <ChatScreen wide className={SCREEN}>
      <CommPresence me={me} agencyId={agencyId} />
      <TeamChatTabs subAccountId={subAccountId} me={me} tab="team" unread={unread} alone={alone ? { agency: alone, support } : null} className={conv ? "max-lg:hidden" : undefined} />
      <div className="flex min-h-0 flex-1">
        <MyTeamRail subAccountId={subAccountId} initial={team} active={conv?.id ?? null} className={cn("lg:w-64 xl:w-80", conv ? "hidden lg:flex" : "flex w-full")} />
        {chat && conv ? (
          <InternalCallExtensions key={conv.id} agencyId={agencyId} subAccountId={subAccountId} conversationId={conv.id} kind={conv.kind as "account_group" | "account_dm"} title={conv.name} me={me} otherUserId={conv.otherUserId} archived={conv.archived}>
            <ChatPane
              key={conv.id}
              agencyId={agencyId}
              me={me}
              initial={{ ...chat, now: new Date(Date.now() - 5_000).toISOString() }}
              title={conv.kind === "account_group" ? `#${conv.name}` : conv.name}
              subtitle={conv.archived ? "Archived" : conv.kind === "account_group" ? "Only this channel's members see it" : "Only the two of you see this"}
              actions={conv.kind === "account_group" && team.can_manage && !conv.archived ? <ChannelSettings subAccountId={subAccountId} me={me} channel={{ id: conv.id, name: conv.name }} people={conv.people} team={team} /> : null}
              back={
                <Link href={myTeamHref(subAccountId)} className="-ml-1 rounded-lg p-2 text-muted hover:bg-surface-muted hover:text-ink lg:hidden" aria-label="All chats">
                  <ArrowLeft className="size-4" />
                </Link>
              }
            />
          </InternalCallExtensions>
        ) : (
          <div className="hidden min-w-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center lg:flex">
            <span className="grid size-12 place-items-center rounded-full bg-surface-muted text-muted"><Lock className="size-5" /></span>
            <p className="font-medium text-ink">Your team&apos;s own space</p>
            <p className="max-w-sm text-sm text-muted">Pick a channel or someone to message. Only people on your account can be here; your agency can&apos;t see or join any of it.</p>
          </div>
        )}
      </div>
    </ChatScreen>
  );
}

const SCREEN = "bg-surface lg:-mx-8 lg:-my-8 lg:flex lg:h-dvh lg:min-h-[28rem] lg:flex-col";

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
