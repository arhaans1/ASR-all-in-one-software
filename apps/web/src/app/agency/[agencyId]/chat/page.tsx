import {
  ensureCommClientConversation,
  ensureCommInternalTeam,
  COMM_STAGES,
  funnelTypeChoices,
  funnelTypeName,
  getCommConversation,
  getClientHubRail,
  getCallRecordingSettings,
  getCommThread,
  getProject,
  getSubAccountAccess,
  getTeamChat,
  listAgencyFunnelTypes,
  listAgencyTeam,
  listClientTickets,
  listCommCards,
  listCallbacks,
  listCallLog,
  listCallRecordings,
  listCallSettings,
  listCommGroups,
  listCommMessages,
  listProjects,
  listTeamNotes,
  openCommClientDm,
  openCommDm,
  pickCommTopic,
  projectStatusLabel,
  UserFacingError,
  type CommClientProject,
} from "@asr/core";
import { ArrowLeft, ExternalLink, FolderKanban, MessagesSquare, NotebookPen, Webhook } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { CallLog } from "@/components/comm-calls/call-log";
import { CallRecordings } from "@/components/comm-calls/call-recordings";
import { HubCallExtensions, InternalCallExtensions } from "@/components/comm-calls/chat-extensions";
import { ChatPane } from "@/components/comm-hub/chat-pane";
import { CommHubExtras } from "@/components/comm-hub/hub-extras";
import { ClientTickets } from "@/components/comm-hub/client-tickets";
import { GroupEditor, GroupMenu } from "@/components/comm-hub/group-menu";
import { HubRail } from "@/components/comm-hub/hub-rail";
import { LibraryPage, type LibrarySearch } from "@/components/library/library-page";
import { Card, cn, EmptyState } from "@/components/ui";
import { DropdownItem } from "@/components/ui/overlay";
import { asUser, requireAgencySection } from "@/lib/session";
import { FormDialog } from "@/components/form-dialog";
import { ChatScreen } from "@/components/shell/chat-screen";
import { ProjectFields } from "@/components/projects/fields";
import { createAgencyProjectAction } from "../projects/actions";
import { ProjectPeek } from "../projects/peek";
import { TeamChatThread, TeamNotes } from "./panels";

export const metadata = { title: "Client Hub" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Search = { c?: string; dm?: string; tab?: string; topic?: string; thread?: string; team?: string; notes?: string; old?: string; project?: string; rq?: string; before?: string } & LibrarySearch;

/**
 * The Client Hub (docs/COMM-HUB.md): every client account's chat (topics, threads, files that land in the client's
 * Library), its project (stage, "+ New project", Projects & Tasks), the agency's Internal Team, groups and DMs, on one
 * page. `?c=<client>&tab=chat|projects|library|calls|tickets|recordings&topic=&thread=` (`&project=<id>` picks one of several projects),
 * `?team=internal|group:<id>|dm:<user>`, and the team's private notes on a client at `?notes=<client>` (the old
 * `?c=<client>&tab=notes` still opens them). The agency's team assigned to some clients only opens just those
 * (docs/COMM-HUB.md "Who sees which clients"). Everything is read as the signed-in person (RLS).
 */
export default async function ClientHubPage({ params, searchParams }: { params: Promise<{ agencyId: string }>; searchParams: Promise<Search> }) {
  const { agencyId } = await params;
  const sp = await searchParams;
  const ctx = await requireAgencySection(agencyId, "chat");
  const base = `/agency/${agencyId}/chat`;
  const notesFor = sp.notes && UUID.test(sp.notes) ? sp.notes : sp.tab === "notes" && sp.c && UUID.test(sp.c) ? sp.c : null;
  const client = !notesFor && sp.c && UUID.test(sp.c) ? sp.c : null;
  const team = !notesFor && !client ? (sp.team ?? null) : null;
  // A DM with one of this client's people (docs/COMM-HUB.md "Direct messages with clients"): `?c=<client>&dm=<person>`.
  const clientDm = client && sp.dm && UUID.test(sp.dm) ? sp.dm : null;
  const tab = client && !clientDm && (sp.tab === "projects" || sp.tab === "library" || sp.tab === "calls" || sp.tab === "tickets" || sp.tab === "recordings") ? sp.tab : "chat";

  const rail = await asUser((tx) => getClientHubRail(tx, agencyId));
  // Which conversation is open (made on first open if it isn't there yet).
  const opened = await asUser(async (tx) => {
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
  const clientName = (id: string) => rail.clients.find((c) => c.sub_account_id === id)?.name ?? "Client";
  const back = (
    <Link href={base} className="-ml-1 rounded-lg p-2 text-muted hover:bg-surface-muted hover:text-ink lg:hidden" aria-label="All chats">
      <ArrowLeft className="size-4" />
    </Link>
  );

  let main: React.ReactNode;
  if (notesFor) {
    const old = sp.old === "1";
    const data = await asUser(async (tx) => (old ? { notes: [], messages: await getTeamChat(tx, notesFor) } : { notes: await listTeamNotes(tx, notesFor), messages: [] }));
    main = (
      <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Team notes">
        <header className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 sm:px-4">
          {back}
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-semibold text-ink">{clientName(notesFor)} · Team notes</h2>
            <p className="text-xs text-muted">Only your agency's team sees these. The client never does.</p>
          </div>
          <nav className="inline-flex rounded-lg bg-surface-muted p-1 text-sm font-medium">
            <Link href={`${base}?notes=${notesFor}`} className={cn("rounded-md px-3 py-1", !old ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}>Notes</Link>
            <Link href={`${base}?notes=${notesFor}&old=1`} className={cn("rounded-md px-3 py-1", old ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}>Earlier team chat</Link>
          </nav>
          <Link href={`${base}?c=${notesFor}`} className="text-sm font-medium text-brand hover:underline">Back to chat</Link>
        </header>
        {old ? (
          <TeamChatThread key={notesFor} agencyId={agencyId} subAccountId={notesFor} me={ctx.userId} unread={0} messages={data.messages.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() }))} />
        ) : (
          <TeamNotes key={notesFor} agencyId={agencyId} subAccountId={notesFor} notes={data.notes.map((n) => ({ ...n, updatedAt: n.updatedAt.toISOString() }))} />
        )}
      </section>
    );
  } else if (opened && client && tab !== "chat") {
    main = (
      <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={clientName(client)}>
        <header className="flex items-center gap-2 border-b border-line px-3 py-2 sm:px-4">
          {back}
          <h2 className="min-w-0 flex-1 truncate font-semibold text-ink">{clientName(client)}</h2>
          <div data-comm-slot="header-actions" className="flex shrink-0 items-center gap-1">
            <ClientProjectActions agencyId={agencyId} client={client} project={rail.projects?.[client]} me={ctx.userId} />
          </div>
        </header>
        <ClientTabs base={base} client={client} tab={tab} />
        <div className="min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
          {tab === "projects" ? <ProjectsTab agencyId={agencyId} client={client} pick={sp.project} me={ctx.userId} />
            : tab === "calls" ? <CallsTab client={client} me={ctx.userId} />
            : tab === "tickets" ? <TicketsTab agencyId={agencyId} client={client} />
            : tab === "recordings" ? <RecordingsTab agencyId={agencyId} client={client} base={`${base}?c=${client}&tab=recordings`} search={sp.rq} before={sp.before} />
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
      return { conversation, topicId: topic.id, ...page, threadId: thread ? threadId : null, thread, group, calls, cards: await listCommCards(tx, conversation.id) };
    });
    if (data) {
      const conv = data.conversation;
      const subtitle =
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
          tabs={conv.kind === "client" && client ? <ClientTabs base={base} client={client} tab="chat" /> : undefined}
          actions={conv.kind === "client" && client ? <ClientProjectActions agencyId={agencyId} client={client} project={rail.projects?.[client]} me={ctx.userId} /> : undefined}
          menu={
            conv.kind === "client" && client ? (
              <>
                {rail.agency_wide ? <DropdownItem asChild><Link href={`${base}?notes=${client}`}><NotebookPen /> Team notes</Link></DropdownItem> : null}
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
        {data.calls ? (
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
      <div className={cn("flex items-center gap-2 border-b border-line px-4 py-3 sm:px-6", (opened || notesFor) && "hidden lg:flex")}>
        <MessagesSquare className="size-5 text-brand" />
        <h1 className="text-lg font-semibold text-ink">Client Hub</h1>
        <p className="hidden text-sm text-muted md:block">Talk with every client and your team in one place.</p>
        <Link href={`${base}/webhooks`} className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-medium text-muted hover:bg-surface-muted hover:text-ink">
          <Webhook className="size-4" /> Webhooks
        </Link>
      </div>
      <div className="flex min-h-0 flex-1 bg-surface">
        <HubRail agencyId={agencyId} initial={rail} active={active} hidden={!!(opened || notesFor)} />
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

function ClientTabs({ base, client, tab }: { base: string; client: string; tab: string }) {
  const tabs = [
    { key: "chat", label: "Chat", href: `${base}?c=${client}` },
    { key: "projects", label: "Projects & Tasks", href: `${base}?c=${client}&tab=projects` },
    { key: "library", label: "Library", href: `${base}?c=${client}&tab=library` },
    { key: "calls", label: "Calls", href: `${base}?c=${client}&tab=calls` },
    { key: "tickets", label: "Tickets", href: `${base}?c=${client}&tab=tickets` },
    { key: "recordings", label: "Call Recordings", href: `${base}?c=${client}&tab=recordings` },
  ];
  return (
    <nav aria-label="Client" className="no-scrollbar flex gap-3 overflow-x-auto border-b border-line px-3 text-sm font-medium sm:gap-4 sm:px-4">
      {tabs.map((t) => (
        <Link key={t.key} href={t.href} aria-current={t.key === tab ? "page" : undefined} className={cn("shrink-0 border-b-2 py-2 whitespace-nowrap", t.key === tab ? "border-brand text-ink" : "border-transparent text-muted hover:text-ink")}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

/** Every call with this client, newest first, with Call back (docs/COMM-HUB.md "Calls, callbacks and voice notes"). */
async function CallsTab({ client, me }: { client: string; me: string }) {
  const entries = await asUser((tx) => listCallLog(tx, client));
  return <CallLog entries={entries} me={me} subAccountId={client} side="agency" />;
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
 * The client's recorded calls with their transcripts (docs/COMM-HUB.md "Call recordings"), newest first; `rq` searches
 * what was said, `before` shows older ones. The agency's team on this client only (RLS).
 */
async function RecordingsTab({ agencyId, client, base, search, before }: { agencyId: string; client: string; base: string; search?: string; before?: string }) {
  const PAGE = 25;
  const older = before && !Number.isNaN(Date.parse(before)) ? new Date(before) : null;
  const q = search?.trim().slice(0, 200) || null;
  const { entries, settings } = await asUser(async (tx) => ({
    entries: await listCallRecordings(tx, { agencyId, subAccountId: client, search: q, before: older, limit: PAGE + 1 }),
    settings: await getCallRecordingSettings(tx, agencyId),
  }));
  const page = entries.slice(0, PAGE);
  const query = q ? `&rq=${encodeURIComponent(q)}` : "";
  return (
    <CallRecordings
      key={`${q ?? ""}|${before ?? ""}`}
      agencyId={agencyId}
      client={client}
      entries={page}
      settings={settings}
      search={q}
      action={base.split("?")[0]!}
      newestHref={older ? `${base}${query}` : null}
      olderHref={entries.length > PAGE ? `${base}${query}&before=${encodeURIComponent(page.at(-1)!.startedAt)}` : null}
    />
  );
}

/**
 * The client's project in the Client Hub (docs/COMM-HUB.md "Projects in the Client Hub"): the current one (or
 * `?project=`), a switch between them when there are several, and its board (ProjectPeek).
 */
async function ProjectsTab({ agencyId, client, pick, me }: { agencyId: string; client: string; pick?: string; me: string }) {
  const data = await asUser(async (tx) => {
    const projects = (await listProjects(tx, { subAccountId: client })).filter((p) => p.status !== "archived");
    const order = (status: string) => {
      const i = COMM_STAGES.findIndex((g) => (g.statuses as readonly string[]).includes(status));
      return i < 0 ? COMM_STAGES.length : i;
    };
    projects.sort((a, b) => order(a.status) - order(b.status) || b.createdAt.getTime() - a.createdAt.getTime());
    const chosen = projects.find((p) => p.id === pick) ?? projects[0];
    if (!chosen) return null;
    const [project, team, { types }] = [await getProject(tx, client, chosen.id), await listAgencyTeam(tx, agencyId), await listAgencyFunnelTypes(tx, agencyId, { includeArchived: true })];
    const list = projects.map((p) => ({ id: p.id, name: p.name, status: p.status }));
    return project ? { project, team, types, list } : null;
  });
  const base = `/agency/${agencyId}/chat?c=${client}&tab=projects`;
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      {data ? (
        <Card className="p-4 sm:p-5">
          <h3 className="mb-3 text-base font-semibold text-ink">{data.project.name}</h3>
          {data.list.length > 1 ? (
            <nav aria-label="Projects" className="mb-3 flex flex-wrap gap-1">
              {data.list.map((p) => (
                <Link key={p.id} href={`${base}&project=${p.id}`} aria-current={p.id === data.project.id ? "true" : undefined}
                  className={cn("rounded-full px-3 py-1 text-xs font-medium", p.id === data.project.id ? "bg-ink text-surface" : "bg-surface-muted text-muted hover:text-ink")}>
                  {p.name} · {projectStatusLabel(p.status)}
                </Link>
              ))}
            </nav>
          ) : null}
          <ProjectPeek agencyId={agencyId} project={data.project} team={data.team} funnelName={funnelTypeName(data.types, data.project.funnelType)} />
        </Card>
      ) : (
        <EmptyState icon={FolderKanban} title="No project yet" action={<ClientProjectActions agencyId={agencyId} client={client} project={undefined} me={me} only="new" />}>
          Start one from a template to plan this client&apos;s work.
        </EmptyState>
      )}
    </div>
  );
}

/**
 * The client header's project stage (a pill that opens Projects & Tasks, Overdue in red) and "+ New project" from a
 * template (docs/COMM-HUB.md "Projects in the Client Hub").
 */
async function ClientProjectActions({ agencyId, client, project, me, only }: { agencyId: string; client: string; project: CommClientProject | undefined; me: string; only?: "new" }) {
  const { team, types } = await asUser(async (tx) => ({ team: await listAgencyTeam(tx, agencyId), ...(await listAgencyFunnelTypes(tx, agencyId, { includeArchived: true })) }));
  return (
    <>
      {project && !only ? (
        <Link href={`/agency/${agencyId}/chat?c=${client}&tab=projects`} data-client-stage-pill={project.stage ?? ""} title={project.count > 1 ? `${project.name} (${project.count} projects)` : project.name}
          className="hidden items-center gap-1.5 rounded-full bg-surface-muted px-2.5 py-1 text-xs font-medium text-ink hover:bg-line/60 sm:inline-flex">
          <span className={cn("size-1.5 rounded-full", project.stage === "launched" ? "bg-success" : project.stage === "paused" ? "bg-warning" : project.stage === "closed" ? "bg-muted" : "bg-brand")} aria-hidden />
          {project.statusLabel}
          {project.overdue ? <span className="text-danger">· Overdue</span> : null}
        </Link>
      ) : null}
      <FormDialog trigger="+ New project" triggerVariant={only ? "primary" : "secondary"} triggerSize="sm" plusIcon={false} triggerClassName={only ? undefined : "hidden sm:inline-flex"}
        title="New project" description="Phases and tasks are listed from the template. You can change everything afterwards." action={createAgencyProjectAction.bind(null, agencyId)} submitLabel="Create project" wide>
        <input type="hidden" name="subAccountId" value={client} />
        <input type="hidden" name="from" value="hub" />
        <ProjectFields operators={team} templates={funnelTypeChoices(types)} defaults={{ operatorId: me }} />
      </FormDialog>
    </>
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
