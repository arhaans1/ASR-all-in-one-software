import { VoiceOutgoing } from "@/components/voice-agent/outgoing";
import { VoiceCallList } from "@/components/voice-agent/voice-calls";
import {
  agencyChatOff,
  canSeeAgencySection,
  ensureCommClientConversation,
  ensureCommInternalTeam,
  COMM_STAGES,
  funnelTypeChoices,
  funnelTypeName,
  getCommConversation,
  getWorkspaceTeam,
  listWorkspaceCalls,
  getClientHubRail,
  getCallRecordingSettings,
  getCommThread,
  getNotetakerSetup,
  getProject,
  getSubAccountAccess,
  getTeamChat,
  listAgencyFunnelTypes,
  listAgencyTeam,
  listClientTickets,
  listCommCards,
  listCallbacks,
  listCallLog,
  listCallRecordings, listVoiceCalls,
  aiAgentProducts,
  getBrain,
  listVoiceClientPeople,
  listVoiceSchedules,
  listCallSettings,
  listCommGroups,
  listCommMessages,
  hubMeetingsToRecord,
  listMeetings,
  listProjects,
  openCommClientDm,
  openCommDm,
  pickCommTopic,
  UserFacingError,
  type CommClientProject,
} from "@asr/core";
import { formatHourLabel } from "@asr/core/comm-calls-client";
import { ArrowLeft, BookOpen, ExternalLink, Archive, FolderKanban, ListChecks, MessageCircle, MessagesSquare, MoreHorizontal, NotebookPen, Phone, Ticket, Video } from "lucide-react";
import { redirect } from "next/navigation";
import { IntentLink as Link } from "@/components/intent-link";
import { CallLog } from "@/components/comm-calls/call-log";
import { AutoRecord } from "@/components/comm-calls/call-recordings";
import { MyTeamMenu, WorkspaceCallLog } from "@/components/comm-calls/workspace-team";
import { CallStatusPicker, HubCallExtensions, InternalCallExtensions } from "@/components/comm-calls/chat-extensions";
import { CommPresence } from "@/components/comm-hub/presence";
import { ChatPane } from "@/components/comm-hub/chat-pane";
import { CommHubExtras } from "@/components/comm-hub/hub-extras";
import { ClientTickets } from "@/components/comm-hub/client-tickets";
import { GroupEditor, GroupMenu } from "@/components/comm-hub/group-menu";
import { HubRail } from "@/components/comm-hub/hub-rail";
import { MeetingsPanel } from "@/components/meetings/meetings-panel";
import { LibraryPage, type LibrarySearch } from "@/components/library/library-page";
import { Avatar, buttonClass, cn, EmptyState } from "@/components/ui";
import { DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { accountHome } from "@/lib/account-home";
import { asUser, requireAgencySection } from "@/lib/session";
import { FormDialog } from "@/components/form-dialog";
import { ChatScreen } from "@/components/shell/chat-screen";
import { ProjectFields } from "@/components/projects/fields";
import { ProjectBoard } from "@/components/projects/board";
import { StatusSelect, UnarchiveButton } from "@/components/projects/status-select";
import { teamLabel } from "@/components/projects/team-label";
import { notesCount, ProjectRoad, TasksAndNotes } from "@/components/projects/workspace";
import { NotesButton } from "@/components/team-notes/panel-state";
import { loadTeamNotes, projectNote } from "@/lib/team-notes";
import { agencyBoardAction, createAgencyProjectAction, setProjectStatusAction } from "../projects/actions";
import { TeamChatThread } from "./panels";

export const metadata = { title: "Client Hub" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Search = { c?: string; dm?: string; tab?: string; topic?: string; thread?: string; team?: string; notes?: string; old?: string; project?: string; calls?: string; panel?: string } & LibrarySearch;

/**
 * The Client Hub (docs/COMM-HUB.md): every client account's chat (topics, threads, files that land in the client's
 * Library), its project (stage, "+ New project", Projects & Tasks), the agency's Internal Team, groups and DMs, on one
 * page. `?c=<client>&tab=chat|projects|library|calls|tickets|meetings&topic=&thread=` (`&project=<id>` picks one of several projects),
 * `?team=internal|group:<id>|dm:<user>`. The team's private notes on a client are beside its tasks (`tab=projects`;
 * `&panel=notes` opens them on a phone); their older addresses `?notes=<client>` and `?c=<client>&tab=notes` go there,
 * and `?notes=<client>&old=1` is the earlier team chat. The agency's team assigned to some clients only opens just those
 * (docs/COMM-HUB.md "Who sees which clients"). A client whose projects are all archived opens for the agency's owner
 * only (docs/COMM-HUB.md "Archived clients"). A self-managed client isn't in the Client Hub at all (docs/COMM-HUB.md
 * "Self-managed accounts"): any link to one says so, with where to go instead. Everything is read as the signed-in
 * person (RLS).
 */
export default async function ClientHubPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<Search> }) {
  const { agencyId } = await params;
  const sp = await searchParams;
  const ctx = await requireAgencySection(agencyId, "chat");
  const base = `/agency/${agencyId}/chat`;
  const notesFor = sp.notes && UUID.test(sp.notes) ? sp.notes : sp.tab === "notes" && sp.c && UUID.test(sp.c) ? sp.c : null;
  if (notesFor && sp.old !== "1") redirect(`${base}?c=${notesFor}&tab=projects&panel=notes`);
  const client = !notesFor && sp.c && UUID.test(sp.c) ? sp.c : null;
  const team = !notesFor && !client ? (sp.team ?? null) : null;
  // A DM with one of this client's people (docs/COMM-HUB.md "Direct messages with clients"): `?c=<client>&dm=<person>`.
  const clientDm = client && sp.dm && UUID.test(sp.dm) ? sp.dm : null;
  const tab = client && !clientDm && (sp.tab === "projects" || sp.tab === "library" || sp.tab === "calls" || sp.tab === "tickets" || sp.tab === "meetings") ? sp.tab : "chat";

  const rail = await asUser((tx) => getClientHubRail(tx, agencyId));
  const listed = (id: string) => rail.clients.find((c) => c.sub_account_id === id) ?? rail.archived_clients?.find((c) => c.sub_account_id === id);
  const asked = notesFor ?? client;
  const account = asked && !listed(asked) ? await asUser((tx) => getSubAccountAccess(tx, ctx.userId, asked)) : null;
  const selfManaged = account?.agency.id === agencyId && agencyChatOff(account.subAccount) ? account.subAccount : null;
  // Which conversation is open (made on first open if it isn't there yet).
  const opened = selfManaged ? null : await asUser(async (tx) => {
    if (client && clientDm) return { key: `cdm:${client}:${clientDm}`, id: await openCommClientDm(tx, client, clientDm) };
    if (client) return { key: `client:${client}`, id: await ensureCommClientConversation(tx, client) };
    if (team === "internal") return { key: "internal", id: await ensureCommInternalTeam(tx, agencyId) };
    if (team?.startsWith("group:") && UUID.test(team.slice(6))) return { key: team, id: team.slice(6) };
    if (team?.startsWith("dm:") && UUID.test(team.slice(3))) return { key: team, id: await openCommDm(tx, agencyId, team.slice(3)) };
    return null;
  }).catch((error) => {
    if (error instanceof UserFacingError) return null;
    throw error;
  });
  const active = notesFor ? `client:${notesFor}` : (opened?.key ?? null);
  const clientName = (id: string) => listed(id)?.name ?? "Client";
  const canArchive = rail.can_archive === true;
  const back = (
    <Link href={base} className="-ml-1 rounded-lg p-2 text-muted hover:bg-surface-muted hover:text-ink lg:hidden" aria-label="All chats">
      <ArrowLeft className="size-4" />
    </Link>
  );

  let main: React.ReactNode;
  if (selfManaged) {
    main = <SelfManagedClient agencyId={agencyId} client={selfManaged} back={back} tickets={canSeeAgencySection(ctx, "client_tickets")} />;
  } else if (notesFor && listed(notesFor)) {
    const messages = await asUser((tx) => getTeamChat(tx, notesFor));
    main = (
      <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Earlier team chat">
        <header className="flex items-center gap-2 border-b border-line px-3 py-2 sm:px-4">
          <Link href={`${base}?c=${notesFor}&tab=projects&panel=notes`} className="-ml-1 rounded-lg p-2 text-muted hover:bg-surface-muted hover:text-ink" aria-label="Back to Team notes" title="Back to Team notes">
            <ArrowLeft className="size-4" />
          </Link>
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-semibold text-ink">Earlier team chat</h2>
            <p className="truncate text-xs text-muted">{clientName(notesFor)} · Only your agency&apos;s team sees this.</p>
          </div>
        </header>
        <TeamChatThread key={notesFor} agencyId={agencyId} subAccountId={notesFor} me={ctx.userId} unread={0} messages={messages.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() }))} />
      </section>
    );
  } else if (opened && client && tab === "projects") {
    main = <ProjectsTab agencyId={agencyId} client={client} clientName={clientName(client)} conversationId={opened.id} pick={sp.project} me={ctx.userId} back={back} base={base} wide={rail.agency_wide !== false} canArchive={canArchive} />;
  } else if (opened && client && tab !== "chat") {
    main = (
      <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={clientName(client)}>
        <header className="flex items-center gap-2 border-b border-line px-3 py-2 sm:px-4">
          {back}
          <h2 className="min-w-0 flex-1 truncate font-semibold text-ink">{clientName(client)}</h2>
          <div data-comm-slot="header-actions" className="flex shrink-0 items-center gap-1">
            <ClientProjectActions agencyId={agencyId} client={client} project={rail.projects?.[client]} me={ctx.userId} canArchive={canArchive} />
          </div>
        </header>
        <ClientTabs base={base} client={client} tab={tab} />
        <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
          {tab === "calls" ? <CallsTab agencyId={agencyId} client={client} me={ctx.userId} all={sp.calls === "all"} base={`${base}?c=${client}&tab=calls`} />
            : tab === "tickets" ? <TicketsTab agencyId={agencyId} client={client} />
            : tab === "meetings" ? <MeetingsTab agencyId={agencyId} client={client} userId={ctx.userId} />
            : <LibraryTab base={`${base}?c=${client}&tab=library`} client={client} search={sp} />}
        </div>
      </section>
    );
  } else if (opened) {
    const data = await asUser(async (tx) => {
      const conversation = await getCommConversation(tx, opened.id);
      if (!conversation) return null;
      const topic = pickCommTopic(conversation, sp.topic)!;
      const viewer = { isOperator: conversation.isOperator };
      const page = await listCommMessages(tx, topic.id, viewer);
      const threadId = sp.thread && UUID.test(sp.thread) ? sp.thread : null;
      const thread = threadId ? await getCommThread(tx, threadId, viewer) : null;
      const group = conversation.kind === "internal_group" && rail.can_manage_groups ? (await listCommGroups(tx, agencyId)).find((g) => g.id === conversation.id) ?? null : null;
      // A client's chat: its callback cards and the person's own calling status (docs/COMM-HUB.md "Calls, callbacks and voice notes").
      const calls = conversation.kind === "client" || conversation.kind === "client_dm"
        ? { callbacks: await listCallbacks(tx, conversation.id), mine: (await listCallSettings(tx, agencyId)).find((x) => x.userId === ctx.userId) ?? null }
        : null;
      const team = conversation.internal && conversation.subAccountId ? { list: await getWorkspaceTeam(tx, conversation.subAccountId), main: await ensureCommClientConversation(tx, conversation.subAccountId) } : null;
      return { team, conversation, topicId: topic.id, ...page, threadId: thread ? threadId : null, thread, group, calls, cards: await listCommCards(tx, conversation.id) };
    });
    if (data) {
      const conv = data.conversation;
      const subtitle =
        conv.kind === "client" && conv.internal ? "Your own workspace: everyone on its team sees these topics and messages." :
        conv.kind === "client" ? "Shared with the client: they see these topics and messages." :
        conv.kind === "internal_team" ? "Your whole agency team. Clients never see this." :
        conv.kind === "internal_group" ? `Private group · ${conv.people.filter((p) => p.current).length} members${conv.archived ? " · archived" : ""}` :
        conv.kind === "client_dm" ? `${clientName(conv.subAccountId ?? "")} · Only the two of you see this` :
        "Direct message";
      const pane = (
        <CommHubExtras key={conv.id}>
        <ChatPane
          key={conv.id}
          agencyId={agencyId}
          me={ctx.userId}
          initial={{ ...data, now: new Date(Date.now() - 5_000).toISOString() }}
          title={conv.name}
          subtitle={subtitle}
          back={back}
          team={data.team?.list && conv.subAccountId ? <MyTeamMenu hub agencyId={agencyId} subAccountId={conv.subAccountId} conversationId={data.team.main} me={ctx.userId} initial={data.team.list} /> : undefined}
          tabs={conv.kind === "client" && client ? <ClientTabs base={base} client={client} tab="chat" /> : undefined}
          actions={conv.kind === "client" && client ? <ClientProjectActions agencyId={agencyId} client={client} project={rail.projects?.[client]} me={ctx.userId} canArchive={canArchive} /> : undefined}
          menu={
            conv.kind === "client" && client ? (
              <>
                {rail.agency_wide ? <DropdownItem asChild><Link href={`${base}?c=${client}&tab=projects&panel=notes`}><NotebookPen /> Team notes</Link></DropdownItem> : null}
                <DropdownItem asChild><Link href={`/s/${client}`}><ExternalLink /> Open client account</Link></DropdownItem>
              </>
            ) : conv.kind === "client_dm" && client ? (
              <DropdownItem asChild><Link href={`${base}?c=${client}`}><MessagesSquare /> {clientName(client)}'s chat</Link></DropdownItem>
            ) : data.group ? (
              <GroupMenu agencyId={agencyId} group={data.group} />
            ) : null
          }
        />
        </CommHubExtras>
      );
      main = (
        <>
        {data.group ? <GroupEditor agencyId={agencyId} group={data.group} teammates={rail.teammates} me={rail.me} /> : null}
        {conv.internal && conv.subAccountId ? (
          <InternalCallExtensions key={conv.id} workspace agencyId={agencyId} subAccountId={conv.subAccountId} conversationId={conv.id} kind={conv.kind} title={conv.kind === "client" ? "Team Chat" : conv.name} me={ctx.userId} otherUserId={data.team?.list?.people.some((p) => p.id === conv.otherUserId) ? conv.otherUserId : null} archived={!data.team?.list?.on}>
            {pane}
          </InternalCallExtensions>
        ) : data.calls ? (
          <HubCallExtensions key={conv.id} agencyId={agencyId} subAccountId={conv.subAccountId ?? client ?? ""} conversationId={conv.id} me={ctx.userId} teamCalls={rail.agency_wide} callsEnabled={!!data.calls.mine?.enabled} initialStatus={data.calls.mine?.status ?? "online"} initialCallbacks={data.calls.callbacks}>
            {pane}
          </HubCallExtensions>
        ) : conv.kind === "dm" || conv.kind === "internal_team" || conv.kind === "internal_group" ? (
          <InternalCallExtensions key={conv.id} agencyId={agencyId} conversationId={conv.id} kind={conv.kind} title={conv.name} me={ctx.userId} otherUserId={conv.otherUserId} archived={conv.archived}>
            {pane}
          </InternalCallExtensions>
        ) : pane}
        </>
      );
    }
  }

  return (
    <ChatScreen wide className="lg:-mx-8 lg:-my-8 lg:flex lg:h-dvh lg:min-h-[28rem] lg:flex-col">
      <CommPresence me={ctx.userId} agencyId={agencyId} />
      <div className="flex min-h-0 flex-1 bg-surface">
        <HubRail agencyId={agencyId} initial={rail} active={active} hidden={!!(opened || notesFor || selfManaged)} />
        {main ?? (
          <div className="hidden flex-1 items-center justify-center p-8 lg:flex">
            <EmptyState icon={MessagesSquare} title="Pick a chat">
              Each client has a shared chat with topics (# General, # Ads…). Your team has Internal Team, groups and direct messages.
            </EmptyState>
          </div>
        )}
      </div>
    </ChatScreen>
  );
}

/** A link to a self-managed client, which isn't in the Client Hub: its account, and the tickets it writes to the agency. */
function SelfManagedClient({ agencyId, client, back, tickets }: { agencyId: string; client: { id: string; name: string }; back: React.ReactNode; tickets: boolean }) {
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={client.name} data-testid="comm-self-managed">
      <header className="flex items-center gap-2 border-b border-line px-3 py-2 sm:px-4 lg:hidden">
        {back}
        <h2 className="min-w-0 flex-1 truncate font-semibold text-ink">{client.name}</h2>
      </header>
      <div className="flex flex-1 items-center justify-center p-6 sm:p-8">
        <EmptyState
          icon={MessagesSquare}
          title={`${client.name} isn't in the Client Hub`}
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Link href={accountHome(client.id)} className={buttonClass("primary", "sm")}>Open client account</Link>
              {tickets ? <Link href={`/agency/${agencyId}/help/clients?clients=self`} className={buttonClass("secondary", "sm")}>Open Tickets</Link> : null}
            </div>
          }
        >
          The client manages this account themselves. When they need you, they raise a support ticket.
        </EmptyState>
      </div>
    </section>
  );
}

function ClientTabs({ base, client, tab }: { base: string; client: string; tab: string }) {
  const tabs = [
    { key: "chat", icon: MessageCircle, label: "Chat", href: `${base}?c=${client}` },
    { key: "projects", icon: ListChecks, label: "Projects & Tasks", href: `${base}?c=${client}&tab=projects` },
    { key: "library", icon: BookOpen, label: "Library", href: `${base}?c=${client}&tab=library` },
    { key: "calls", icon: Phone, label: "Calls", href: `${base}?c=${client}&tab=calls` },
    { key: "tickets", icon: Ticket, label: "Tickets", href: `${base}?c=${client}&tab=tickets` },
    { key: "meetings", icon: Video, label: "Meetings", href: `${base}?c=${client}&tab=meetings` },
  ];
  return (
    <nav aria-label="Client" className="no-scrollbar flex gap-3 overflow-x-auto border-b border-line px-3 text-sm font-medium sm:gap-4 sm:px-4">
      {tabs.map((t) => (
        <Link key={t.key} href={t.href} aria-current={t.key === tab ? "page" : undefined} className={cn("inline-flex shrink-0 items-center gap-1.5 border-b-2 py-2 whitespace-nowrap", t.key === tab ? "border-brand text-ink" : "border-transparent text-muted hover:text-ink")}>
          <t.icon className="hidden size-4 sm:block" aria-hidden />
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

/** Every call with this client, newest first, with Call back (docs/COMM-HUB.md "Calls, callbacks and voice notes"). */
async function CallsTab({ agencyId, client, me, all, base }: { agencyId: string; client: string; me: string; all: boolean; base: string }) {
  // Each call's recordings (docs/COMM-HUB.md "Call recordings"), read as the person: RLS gives them to the agency's team only.
  const own = await asUser(async (tx) => {
    const team = await getWorkspaceTeam(tx, client);
    if (!team) return null;
    // The team's calls aren't recorded; recordings from when it was used like a client account stay reachable.
    const old = await listCallLog(tx, client, 200);
    const recordings = old.length ? await listCallRecordings(tx, { agencyId, subAccountId: client, callIds: old.map((c) => c.id), limit: 500 }) : [];
    return { team, calls: await listWorkspaceCalls(tx, client, all ? 200 : 50), recordings, recorded: old.filter((c) => recordings.some((r) => r.callId === c.id)) };
  });
  if (own) {
    return (
      <div className="mx-auto max-w-3xl space-y-3">
        <WorkspaceCallLog entries={own.calls} me={me} subAccountId={client} team={own.team} />
        {!all && own.calls.length >= 50 ? <Link href={`${base}&calls=all`} className="block text-center text-sm font-medium text-brand hover:underline">Show older calls</Link> : null}
        {own.recorded.length ? (
          <>
            <h3 className="pt-3 text-sm font-semibold text-ink">Recorded calls</h3>
            <CallLog entries={own.recorded} me={me} subAccountId={client} side="agency" recordings={own.recordings} callable={false} />
          </>
        ) : null}
      </div>
    );
  }
  const { entries, recordings, settings, voice, voiceRecordings, agent } = await asUser(async (tx, user) => {
    const entries = await listCallLog(tx, client, all ? 200 : 50);
    const voice = await listVoiceCalls(tx, { agencyId, subAccountId: client, limit: all ? 200 : 20 });
    const ids = voice.flatMap((c) => c.recordingId ?? []);
    const on = (await aiAgentProducts(tx, client)).voice;
    return {
      entries,
      voice,
      // The voice Account Manager can call them (docs/VOICE-AGENT.md "Outgoing calls").
      agent: on ? {
        name: (await getBrain(tx, { agencyId, subAccountId: null })).settings.displayName || "Account Manager",
        people: await listVoiceClientPeople(tx, client),
        schedules: await listVoiceSchedules(tx, client),
        timeZone: (await getSubAccountAccess(tx, user.sub, client))?.subAccount.timezone || "Asia/Kolkata",
      } : null,
      voiceRecordings: ids.length ? await listCallRecordings(tx, { agencyId, ids, limit: 500 }) : [],
      recordings: await listCallRecordings(tx, { agencyId, subAccountId: client, callIds: entries.map((c) => c.id), limit: 500 }),
      settings: await getCallRecordingSettings(tx, agencyId),
    };
  });
  return (
    <div className="mx-auto max-w-3xl space-y-3">
      {settings ? <AutoRecord agencyId={agencyId} auto={settings.auto} canChange={settings.canChange} /> : null}
      {agent ? <VoiceOutgoing agencyId={agencyId} subAccountId={client} {...agent} /> : null}
      {voice.length ? (
        <>
          <h3 className="pt-1 text-sm font-semibold text-ink">Calls with the AI Account Manager</h3>
          <VoiceCallList calls={voice} recordings={voiceRecordings} />
          <h3 className="pt-3 text-sm font-semibold text-ink">Calls with your team</h3>
        </>
      ) : null}
      <CallLog entries={entries} me={me} subAccountId={client} side="agency" recordings={recordings} />
      {!all && entries.length >= 50 ? <Link href={`${base}&calls=all`} className="block text-center text-sm font-medium text-brand hover:underline">Show older calls</Link> : null}
    </div>
  );
}

/** Google Meet calls the notetaker recorded with this client, and the team's internal ones about them (docs/NOTETAKER.md). */
async function MeetingsTab({ agencyId, client, userId }: { agencyId: string; client: string; userId: string }) {
  const d = await asUser(async (tx) => ({
    entries: await listMeetings(tx, { subAccountId: client }),
    setup: await getNotetakerSetup(tx, client),
    upcoming: await hubMeetingsToRecord(tx, client),
    timeZone: (await getSubAccountAccess(tx, userId, client))?.subAccount.timezone,
  }));
  return (
    <div className="mx-auto max-w-3xl" data-comm-slot="meetings">
      <MeetingsPanel key={client} agencyId={agencyId} subAccountId={client} timeZone={d.timeZone || "Asia/Kolkata"} initial={d.entries} setup={d.setup} upcoming={d.upcoming} canManage={!!d.setup} />
    </div>
  );
}

/**
 * The client's tickets from the chat (docs/COMM-HUB.md "Tickets"): number, status, priority, assignee, board and a link
 * to the chat message.
 */
async function TicketsTab({ agencyId, client }: { agencyId: string; client: string }) {
  const { tickets, people } = await asUser(async (tx) => {
    const [tickets, team] = [await listClientTickets(tx, client), await listAgencyTeam(tx, agencyId)];
    return { tickets, people: Object.fromEntries(team.map((m) => [m.userId, m.name || m.email])) };
  });
  return (
    <div className="mx-auto max-w-5xl" data-comm-slot="tickets">
      <ClientTickets agencyId={agencyId} subAccountId={client} tickets={tickets} people={people} chatHref={`/agency/${agencyId}/chat?c=${client}`} />
    </div>
  );
}

/**
 * Projects & Tasks in the Client Hub (docs/COMM-HUB.md "Projects in the Client Hub"): the client's current project (or
 * `?project=`) with its status next to the name, the Road to launch, the tasks, and the agency's private Team notes
 * beside them. The notes are there before there's a project, too. Archived projects are the agency owner's only: last in
 * the switch, with Unarchive.
 */
async function ProjectsTab({ agencyId, client, clientName, conversationId, pick, me, back, base, wide, canArchive }: { agencyId: string; client: string; clientName: string; conversationId: string; pick?: string; me: string; back: React.ReactNode; base: string; wide: boolean; canArchive: boolean }) {
  const { data, notes, conversation, calls, access } = await asUser(async (tx) => {
    const projects = (await listProjects(tx, { subAccountId: client })).filter((p) => canArchive || p.status !== "archived");
    const order = (status: string) => {
      const i = COMM_STAGES.findIndex((g) => (g.statuses as readonly string[]).includes(status));
      return i < 0 ? COMM_STAGES.length : i;
    };
    projects.sort((a, b) => order(a.status) - order(b.status) || b.createdAt.getTime() - a.createdAt.getTime());
    const chosen = projects.find((p) => p.id === pick) ?? projects[0];
    const project = chosen ? await getProject(tx, client, chosen.id) : null;
    return {
      data: project ? { project, list: projects.map((p) => ({ id: p.id, name: p.name, archived: p.status === "archived" })), team: await listAgencyTeam(tx, agencyId), types: (await listAgencyFunnelTypes(tx, agencyId, { includeArchived: true })).types } : null,
      // Everyone on the agency's team; someone assigned to some clients has the project's own notes only.
      notes: wide ? await loadTeamNotes(tx, client) : null,
      conversation: await getCommConversation(tx, conversationId),
      calls: (await listCallSettings(tx, agencyId)).find((x) => x.userId === me) ?? null,
      access: await getSubAccountAccess(tx, me, client),
    };
  });
  const project = data?.project ?? null;
  const tab = `${base}?c=${client}&tab=projects`;
  const funnelName = data ? funnelTypeName(data.types, data.project.funnelType) : null;
  const users = conversation?.people.filter((p) => p.side === "client" && p.current).length ?? 0;
  const own = projectNote(project);
  const panel = notes || own ? { agencyId, subAccountId: client, clientName, notes, project: own } : null;
  const links = project ? ([["Drive folder", project.driveFolderUrl], ["Assets folder", project.assetsFolderUrl], ["Onboarding worksheet", project.worksheetUrl]] as const).filter((l) => l[1]) : [];
  const full = project ? `/s/${client}/dashboard/project?project=${project.id}` : null;
  const newProject = (first: boolean) => <NewProject agencyId={agencyId} client={client} me={me} first={first} canArchive={canArchive} />;
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={clientName}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-line px-3 py-2.5 sm:px-4">
        {back}
        <span className="max-sm:hidden"><Avatar name={clientName} size="lg" /></span>
        <div className="min-w-0 flex-1">
          {/* On a phone the name has the line to itself, with the status under it. */}
          <div className="flex min-w-0 items-center gap-x-2 gap-y-0.5 max-sm:flex-wrap">
            <h2 className="truncate font-semibold text-ink max-sm:basis-full sm:text-lg">{clientName}</h2>
            {project ? <StatusSelect key={project.id} value={project.status} canArchive={canArchive} onChange={setProjectStatusAction.bind(null, agencyId, client, project.id)} /> : null}
          </div>
          {project ? (
            <p className="truncate text-xs text-muted max-sm:hidden">
              {[funnelName ?? project.name, `Project manager: ${project.operatorName ?? "Nobody yet"}`, users ? `${users} client ${users === 1 ? "user" : "users"}` : null].filter(Boolean).join(" · ")}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {calls?.enabled ? <span className="hidden sm:inline-flex"><CallStatusPicker agencyId={agencyId} initial={calls.status} hours={`${formatHourLabel(calls.from)}–${formatHourLabel(calls.to)}`} /></span> : null}
          {full ? (
            <Link href={full} className={buttonClass("secondary", "sm", "hidden md:inline-flex")}>
              Open full project <ExternalLink />
            </Link>
          ) : null}
          {panel ? <NotesButton count={notesCount(panel)} /> : null}
          <DropdownMenu trigger={<button type="button" className="shrink-0 rounded-lg p-2 text-muted hover:bg-surface-muted hover:text-ink" aria-label="More"><MoreHorizontal className="size-4" /></button>}>
            {full ? <DropdownItem asChild><Link href={full}><FolderKanban /> Open full project</Link></DropdownItem> : null}
            <DropdownItem asChild><Link href={`/s/${client}`}><ExternalLink /> Open client account</Link></DropdownItem>
            {links.length ? <DropdownSeparator /> : null}
            {links.map(([label, url]) => <DropdownItem key={label} asChild><a href={url!} target="_blank" rel="noreferrer"><ExternalLink /> {label}</a></DropdownItem>)}
          </DropdownMenu>
        </div>
      </header>
      <ClientTabs base={base} client={client} tab="projects" />
      <div className="min-h-0 flex-1 overflow-y-auto bg-canvas p-3 sm:p-4">
        <div className="mx-auto max-w-7xl space-y-3 sm:space-y-4">
          {project && data ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="min-w-0 truncate text-sm font-semibold text-ink">{project.name}</h3>
                {data.list.length > 1 ? (
                  <nav aria-label="Projects" className="flex min-w-0 flex-wrap gap-1">
                    {data.list.map((p) => (
                      <Link key={p.id} href={`${tab}&project=${p.id}`} aria-current={p.id === project.id ? "true" : undefined}
                        className={cn("rounded-full px-3 py-1 text-xs font-medium", p.id === project.id ? "bg-ink text-surface" : "bg-surface-muted text-muted hover:text-ink")}>
                        {p.name}{p.archived ? " (archived)" : ""}
                      </Link>
                    ))}
                  </nav>
                ) : null}
                <span className="ml-auto">{newProject(false)}</span>
              </div>
              {project.status === "archived" ? (
                <div role="status" data-testid="project-archived" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line bg-surface p-3 text-sm text-ink sm:p-4">
                  <Archive className="size-4 shrink-0 text-muted" aria-hidden />
                  <p className="min-w-0 flex-1 basis-48">
                    <span className="font-semibold">This project is archived.</span>{" "}
                    <span className="text-muted">{data.list.every((p) => p.archived) ? "Your team doesn't see this client in the Client Hub. Only you, the agency owner, do." : "Only you, the agency owner, see it here."}</span>
                  </p>
                  <UnarchiveButton onChange={setProjectStatusAction.bind(null, agencyId, client, project.id)} />
                </div>
              ) : null}
              <ProjectRoad project={project} audience="team" clientName={clientName} funnelName={funnelName} />
            </>
          ) : null}
          <TasksAndNotes notes={panel}>
            {project && data ? (
              <ProjectBoard
                key={project.id}
                phases={project.phases}
                createdAt={project.createdAt}
                canEdit
                onOp={agencyBoardAction.bind(null, agencyId, client, project.id)}
                team={data.team}
                teamLabel={teamLabel(access?.agency.name)}
              />
            ) : (
              <EmptyState icon={FolderKanban} title="No project yet" action={newProject(true)}>
                Start one from a template to plan this client&apos;s work.
              </EmptyState>
            )}
          </TasksAndNotes>
        </div>
      </div>
    </section>
  );
}

/**
 * The client header's project stage (a pill that opens Projects & Tasks, Overdue in red) and "+ New project" from a
 * template (docs/COMM-HUB.md "Projects in the Client Hub").
 */
function ClientProjectActions({ agencyId, client, project, me, canArchive }: { agencyId: string; client: string; project: CommClientProject | undefined; me: string; canArchive: boolean }) {
  return (
    <>
      {project ? (
        <Link href={`/agency/${agencyId}/chat?c=${client}&tab=projects`} data-client-stage-pill={project.stage ?? ""} title={project.count > 1 ? `${project.name} (${project.count} projects)` : project.name}
          className="hidden items-center gap-1.5 rounded-full bg-surface-muted px-2.5 py-1 text-xs font-medium text-ink hover:bg-line/60 sm:inline-flex">
          <span className={cn("size-1.5 rounded-full", project.stage === "launched" ? "bg-success" : project.stage === "paused" ? "bg-warning" : project.stage === "closed" || !project.stage ? "bg-muted" : "bg-brand")} aria-hidden />
          {project.statusLabel}
          {project.overdue ? <span className="text-danger">· Overdue</span> : null}
        </Link>
      ) : null}
      {project?.status === "archived" && canArchive ? <UnarchiveButton onChange={setProjectStatusAction.bind(null, agencyId, client, project.id)} /> : null}
      <NewProject agencyId={agencyId} client={client} me={me} first={false} canArchive={canArchive} />
    </>
  );
}

/** "+ New project" from a template; `first`: the empty tab's main button (otherwise a small one, on a computer). */
async function NewProject({ agencyId, client, me, first, canArchive }: { agencyId: string; client: string; me: string; first: boolean; canArchive: boolean }) {
  const { team, types } = await asUser(async (tx) => ({ team: await listAgencyTeam(tx, agencyId), ...(await listAgencyFunnelTypes(tx, agencyId, { includeArchived: true })) }));
  return (
    <FormDialog trigger="+ New project" triggerVariant={first ? "primary" : "secondary"} triggerSize="sm" plusIcon={false} triggerClassName={first ? undefined : "hidden sm:inline-flex"}
      title="New project" description="Phases and tasks are listed from the template. You can change everything afterwards." action={createAgencyProjectAction.bind(null, agencyId)} submitLabel="Create project" wide>
      <input type="hidden" name="subAccountId" value={client} />
      <input type="hidden" name="from" value="hub" />
      <ProjectFields operators={team} templates={funnelTypeChoices(types)} defaults={{ operatorId: me }} canArchive={canArchive} />
    </FormDialog>
  );
}

/** The client's Library, inside the hub (chat uploads land in "Chat Uploads / # Topic"). */
async function LibraryTab({ base, client, search }: { base: string; client: string; search: LibrarySearch }) {
  const access = await asUser(async (tx, user) => {
    const a = await getSubAccountAccess(tx, user.sub, client);
    return a ? { ...a, userId: user.sub } : null;
  });
  if (!access) return <p className="text-sm text-muted">You can&apos;t open this client&apos;s Library.</p>;
  return <LibraryPage ctx={access} base={base} search={search} />;
}
