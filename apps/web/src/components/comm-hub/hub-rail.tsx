"use client";

import { COMM_STAGES, COMM_WARNINGS, commDefaultFilter, commHubHref, commRailFilterFor, commRailRead, commStageCounts, commTeamRows, filterCommClientDms, filterCommClients, newerCommRail, type CommLast, type CommRail, type CommRailFilter, type CommSearchHit, type CommStage } from "@asr/core/comm-hub-client";
import { Hash, Lock, Plus, Search, Users, Webhook, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { Avatar, Button, cn, Input } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { createCommGroupAction, openCommDmAction } from "./actions";
import { timeOf } from "./message-parts";
import { COMM_RAIL_READ, COMM_RAIL_REFRESH, type CommRailReadDetail } from "./rail-refresh";
import { commDelivered, paneOpen } from "./browser-rpc";
import { useCommChannel, usePoll } from "./use-comm-feed";

const WHEN = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });
const DAY_KEY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });
export const shortWhen = (iso: string | null) => (!iso ? "" : DAY_KEY.format(new Date(iso)) === DAY_KEY.format(new Date()) ? timeOf(iso) : WHEN.format(new Date(iso)));

export function preview(last: CommLast) {
  if (!last) return "No messages yet";
  const what = last.deleted ? "Message deleted" : last.body || (last.files ? (last.files === 1 ? "Sent a file" : `Sent ${last.files} files`) : "");
  return `${last.author ? `${last.author}: ` : ""}${last.topic ? `#${last.topic} · ` : ""}${what}`;
}

export function Unread({ n }: { n: number }) {
  return n ? <span className="shrink-0 rounded-full bg-brand px-1.5 text-[11px] leading-5 font-semibold text-on-brand" aria-label={`${n} unread`}>{n > 99 ? "99+" : n}</span> : null;
}

/**
 * The Client Hub's left rail (docs/COMM-HUB.md "Rail"): search (clients, team and messages), then two tabs. Team:
 * Internal Team, Groups, and everyone on the team (DMs). Clients: the stage chips (Active, Launched, Paused, Closed)
 * and warning counts (In onboarding, Pending client approval, Overdue), each a filter, one at a time and Active to start
 * with, then the client DMs and client accounts it lists, newest message first (WhatsApp-style), with the project's
 * stage. Opening a client the filter leaves out moves to its stage; the search box looks at every stage. The agency's
 * owner also has Archived: clients whose projects are all archived, which are nowhere else (docs/COMM-HUB.md "Archived
 * clients"). The agency's team assigned to some clients only sees just those clients (no Team tab). Live: a ping on `comm-rail-<agency>` refetches it; opening
 * a chat clears its badge at once (docs/COMM-HUB.md "Rail, unread and search").
 */
export function HubRail({ agencyId, initial, active, hidden }: { agencyId: string; initial: CommRail; active: string | null; hidden?: boolean }) {
  const router = useRouter();
  const [rail, setRail] = useState(initial);
  const wide = rail.agency_wide !== false;
  const onTeamChat = !!active && (active === "internal" || active.startsWith("group:") || active.startsWith("dm:"));
  const [view, setView] = useState<"team" | "clients">(wide && onTeamChat ? "team" : "clients");
  // The client whose chat (or one of its people's DMs) is open.
  const openClient = active?.startsWith("client:") || active?.startsWith("cdm:") ? active.split(":")[1]! : null;
  const [filter, setFilter] = useState<CommRailFilter>(() => commRailFilterFor(initial, openClient, commDefaultFilter(initial)));
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<CommSearchHit[]>([]);
  const [newGroup, setNewGroup] = useState(false);
  useEffect(() => {
    if (wide && onTeamChat) setView("team");
  }, [wide, onTeamChat]);
  // Opening a client (a deep link, a search result, a push) shows its row, whatever its stage. Only on opening: picking
  // another chip, or moving the open client to another stage, leaves the filter alone.
  useEffect(() => {
    if (!openClient) return;
    setView("clients");
    setFilter((cur) => commRailFilterFor(newerCommRail(rail, initial), openClient, cur));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when another chat opens, not on every new copy
  }, [active]);

  // Chats opened whose read isn't saved yet: every copy of the list (the page's own, a refetch that started too early)
  // shows them read until the refetch after the save comes back.
  const reading = useRef(new Map<string, CommRailReadDetail>());
  const withReads = (r: CommRail) => [...reading.current.values()].reduce((acc, d) => commRailRead(acc, d.conversationId, d.left), r);
  // Every copy goes through newerCommRail: going Back to a cached page keeps the newer list on screen.
  const refresh = async (then?: () => void) => {
    const res = await fetch(`/api/comm-hub/rail?agency=${agencyId}`, { cache: "no-store" }).catch(() => null);
    const next = res?.ok ? ((await res.json().catch(() => null)) as CommRail | null) : null;
    then?.();
    if (next) {
      const shown = withReads(next);
      setRail((cur) => newerCommRail(cur, shown));
    }
  };
  const mine = (id: string) => [rail.team, ...rail.groups, ...rail.teammates, ...rail.clients, ...(rail.client_dms ?? [])].some((r) => r?.conversation_id === id);
  const connected = useCommChannel(`comm-rail-${agencyId}`, {
    onChange: () => void refresh(),
    // This list hears every chat of the agency: only the person's own ones reached them (the database checks it too).
    onPing: (id) => mine(id) && !paneOpen(id) && commDelivered(rail.me, id),
  });
  usePoll(() => void refresh(), connected);
  // A fresh read on every navigation (Back included), on coming back to the tab or the app (pageshow), and after your
  // own send, edit or delete; opening a chat clears its badge at once (markCommRailRead).
  useEffect(() => {
    const shown = withReads(initial);
    setRail((cur) => newerCommRail(cur, shown));
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh and withReads only read agencyId and refs
  }, [initial, active]);
  useEffect(() => {
    const on = () => void refresh();
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    const onRead = (e: Event) => {
      const d = (e as CustomEvent<CommRailReadDetail>).detail;
      if (!d.saved) {
        reading.current.set(d.conversationId, d);
        setRail((cur) => commRailRead(cur, d.conversationId, d.left));
        return;
      }
      const mark = reading.current.get(d.conversationId);
      void refresh(() => {
        if (reading.current.get(d.conversationId) === mark) reading.current.delete(d.conversationId);
      });
    };
    window.addEventListener(COMM_RAIL_REFRESH, on);
    window.addEventListener(COMM_RAIL_READ, onRead);
    window.addEventListener("pageshow", on);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(COMM_RAIL_REFRESH, on);
      window.removeEventListener(COMM_RAIL_READ, onRead);
      window.removeEventListener("pageshow", on);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh only reads agencyId
  }, [agencyId]);

  // Messages matching the search (after a pause), only in chats the person can read.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return setHits([]);
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      const res = await fetch(`/api/comm-hub/search?agency=${agencyId}&q=${encodeURIComponent(q)}`, { signal: ctl.signal }).catch(() => null);
      if (res?.ok) setHits(((await res.json()) as { hits: CommSearchHit[] }).hits);
    }, 300);
    return () => (ctl.abort(), clearTimeout(t));
  }, [query, agencyId]);

  const q = query.trim().toLowerCase();
  const projects = rail.projects ?? {};
  const archived = rail.can_archive ? (rail.archived_clients ?? []) : [];
  const team = useMemo(() => commTeamRows(rail).filter((r) => !q || r.name.toLowerCase().includes(q)), [rail, q]);
  const internal = team.filter((r) => r.kind === "internal");
  const groups = team.filter((r) => r.kind === "group");
  const people = team.filter((r) => r.kind === "dm").sort((a, b) => a.name.localeCompare(b.name));
  const listed = filterCommClients(filter === "archived" ? archived : rail.clients, filter, query, projects);
  // Unread keeps the open chat on the list after it's read, so the row doesn't go away under the click.
  const clients = filter === "unread" ? rail.clients.filter((c) => listed.includes(c) || (c.sub_account_id === openClient && filterCommClients([c], "all", query).length)) : listed;
  // Searching finds clients at every stage: the filter's own first, then the others.
  const others = q ? filterCommClients(rail.clients, "all", query).filter((c) => !clients.includes(c)) : [];
  const counts = useMemo(() => commStageCounts(rail.clients, projects), [rail.clients, projects]);
  const dmKey = (d: CommRail["client_dms"][number]) => `cdm:${d.sub_account_id}:${d.user_id}`;
  const filteredDms = filterCommClientDms(rail, filter);
  const clientDms = (rail.client_dms ?? []).filter((d) => (q ? `${d.name} ${d.client_name}`.toLowerCase().includes(q) : filteredDms.includes(d) || (filter === "unread" && active === dmKey(d))));
  const teamUnread = team.reduce((n, r) => n + r.unread, 0);
  const clientsUnread = rail.clients.reduce((n, c) => n + c.unread, 0) + (rail.client_dms ?? []).reduce((n, d) => n + d.unread, 0);
  const pick = (f: CommRailFilter) => setFilter((cur) => (cur === f ? commDefaultFilter(rail) : f));

  const openDm = async (userId: string) => {
    const r = await openCommDmAction(agencyId, userId);
    if (r.ok) router.push(`/agency/${agencyId}/chat?team=dm:${userId}`);
  };

  const teamRow = (r: ReturnType<typeof commTeamRows>[number]) => {
    const key = r.kind === "internal" ? "internal" : r.key;
    const href = r.kind === "internal" ? `/agency/${agencyId}/chat?team=internal` : r.kind === "group" ? `/agency/${agencyId}/chat?team=group:${r.id}` : `/agency/${agencyId}/chat?team=dm:${r.userId}`;
    const row = (
      <>
        <span className="relative shrink-0">
          {r.kind === "dm" ? <Avatar name={r.name} size="sm" /> : <span className="inline-flex size-6 items-center justify-center rounded-md bg-surface-muted text-muted">{r.kind === "group" ? <Lock className="size-3.5" /> : <Users className="size-3.5" />}</span>}
          {r.kind === "dm" && r.online ? <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-surface bg-success" aria-label="online" /> : null}
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate text-sm", r.unread ? "font-semibold text-ink" : "text-ink")}>{r.name}</span>
          {r.last ? <span className="block truncate text-xs text-muted">{preview(r.last)}</span> : null}
        </span>
        <Unread n={r.unread} />
      </>
    );
    const cls = cn("flex w-full items-center gap-2 px-4 py-1.5 text-left hover:bg-surface-muted", active === key && "bg-brand-soft");
    // A DM that doesn't exist yet is made on the first click.
    return r.kind === "dm" && !r.at ? (
      <button key={r.key} type="button" className={cls} onClick={() => void openDm(r.userId)}>{row}</button>
    ) : (
      <Link key={r.key} href={href} className={cls} aria-current={active === key ? "page" : undefined}>{row}</Link>
    );
  };
  const clientRow = (c: CommRail["clients"][number]) => {
    const key = `client:${c.sub_account_id}`;
    const p = projects[c.sub_account_id];
    return (
      <Link key={c.sub_account_id} href={`/agency/${agencyId}/chat?c=${c.sub_account_id}`} aria-current={active === key ? "page" : undefined} className={cn("flex items-start gap-2.5 border-l-[3px] border-transparent py-2 pr-3 pl-2.5 hover:bg-surface-muted", active === key && "border-brand bg-brand-soft")} data-testid="comm-client-row">
        <Avatar name={c.name} size="md" />
        <span className="min-w-0 flex-1">
          {/* The name has the line to itself, so it can be read in a narrow rail. */}
          <span className={cn("line-clamp-2 text-sm leading-snug break-words", c.unread ? "font-semibold text-ink" : "font-medium text-ink")} title={c.name}>{c.name}</span>
          <span className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-xs text-muted">{preview(c.last)}</span>
            <span className="shrink-0 text-[11px] text-subtle" suppressHydrationWarning>{shortWhen(c.last_message_at)}</span>
            <Unread n={c.unread} />
          </span>
          {p ? (
            <span className="mt-0.5 flex items-center gap-1.5 text-[11px]" data-client-stage={p.stage ?? ""}>
              <span className={cn("size-1.5 shrink-0 rounded-full", STAGE_DOT[p.stage ?? "closed"])} aria-hidden />
              <span className="text-muted">{p.statusLabel}</span>
              {p.overdue ? <span className="font-medium text-danger">Overdue</span> : null}
            </span>
          ) : null}
        </span>
      </Link>
    );
  };
  const heading = "px-4 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase";

  return (
    <nav aria-label="Chats" className={cn("flex min-h-0 w-full min-w-0 flex-col border-line lg:w-[236px] lg:shrink-0 lg:border-r", hidden && "hidden lg:flex")}>
      <div className="space-y-2 border-b border-line p-3">
        <div className="flex items-center gap-1">
          <h1 className="min-w-0 flex-1 truncate text-lg font-semibold text-ink">Client Hub</h1>
          <Link href={`/agency/${agencyId}/chat/webhooks`} aria-label="Webhooks" title="Webhooks" className="rounded-lg p-1.5 text-muted hover:bg-surface-muted hover:text-ink">
            <Webhook className="size-4" />
          </Link>
        </div>
        <label className="relative block">
          <span className="sr-only">Search clients, team and messages</span>
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" className="pl-9" type="search" />
        </label>
        {wide ? (
          <div className="grid grid-cols-2 rounded-lg bg-surface-muted p-1 text-sm font-medium" role="tablist" aria-label="Show">
            {(["team", "clients"] as const).map((v) => (
              <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)} data-rail-tab={v}
                className={cn("flex items-center justify-center gap-1.5 rounded-md px-3 py-1", view === v ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}>
                {v === "team" ? "Team" : "Clients"}
                <Unread n={v === "team" ? teamUnread : clientsUnread} />
              </button>
            ))}
          </div>
        ) : null}
        {view === "clients" ? (
          <>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Stage">
              {COMM_STAGES.map((g) => (
                <button key={g.key} type="button" onClick={() => pick(g.key)} aria-pressed={filter === g.key} data-stage-chip={g.key}
                  className={cn("rounded-full px-2.5 py-1 text-xs font-medium", filter === g.key ? "bg-ink text-surface" : "bg-surface-muted text-muted hover:text-ink")}>
                  {g.label} <span className={cn("tabular-nums", filter === g.key ? "opacity-80" : "text-subtle")}>{counts.stages[g.key]}</span>
                </button>
              ))}
              {/* Every client, also those without a project (no stage). */}
              <button type="button" onClick={() => pick("all")} aria-pressed={filter === "all"} data-stage-chip="all"
                className={cn("rounded-full px-2.5 py-1 text-xs font-medium", filter === "all" ? "bg-ink text-surface" : "bg-surface-muted text-muted hover:text-ink")}>
                All <span className={cn("tabular-nums", filter === "all" ? "opacity-80" : "text-subtle")}>{rail.clients.length}</span>
              </button>
              <button type="button" onClick={() => pick("unread")} aria-pressed={filter === "unread"}
                className={cn("rounded-full px-2.5 py-1 text-xs font-medium", filter === "unread" ? "bg-ink text-surface" : "bg-surface-muted text-muted hover:text-ink")}>
                Unread
              </button>
              {rail.can_archive ? (
                <button type="button" onClick={() => pick("archived")} aria-pressed={filter === "archived"} data-stage-chip="archived" title="Only you, the agency owner, see archived clients"
                  className={cn("rounded-full px-2.5 py-1 text-xs font-medium", filter === "archived" ? "bg-ink text-surface" : "bg-surface-muted text-muted hover:text-ink")}>
                  Archived <span className={cn("tabular-nums", filter === "archived" ? "opacity-80" : "text-subtle")}>{archived.length}</span>
                </button>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 px-0.5 text-xs" role="group" aria-label="Needs attention">
              {COMM_WARNINGS.map((w) => (
                <button key={w.key} type="button" onClick={() => pick(w.key)} aria-pressed={filter === w.key} data-warning={w.key}
                  className={cn("rounded hover:underline", filter === w.key && "font-semibold underline", w.key === "overdue" && counts.warnings.overdue ? "text-danger" : "text-muted")}>
                  {w.label} <span className="tabular-nums font-semibold">{counts.warnings[w.key]}</span>
                </button>
              ))}
            </div>
          </>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {hits.length ? (
          <section aria-label="Messages" className="border-b border-line py-1">
            <h3 className={heading}>Messages</h3>
            {hits.map((h) => (
              <Link key={h.message_id} href={commHubHref(agencyId, { kind: h.kind, id: h.conversation_id, subAccountId: h.sub_account_id, otherUserId: h.other_user }, { topic: h.topic_id, thread: h.thread })} className="block px-4 py-2 hover:bg-surface-muted">
                <span className="flex items-baseline justify-between gap-2 text-xs text-muted">
                  <span className="truncate font-medium text-ink">{h.name}{h.kind !== "dm" && h.kind !== "client_dm" ? ` · #${h.topic}` : ""}</span>
                  <span className="shrink-0">{shortWhen(h.at)}</span>
                </span>
                <span className="line-clamp-2 text-sm text-muted"><span className="text-ink">{h.author}:</span> {h.snippet}</span>
              </Link>
            ))}
          </section>
        ) : null}
        {view === "team" ? (
          <section aria-label="Team" className="py-1" data-rail-team>
            {internal.map(teamRow)}
            <div className="flex items-center justify-between pr-2">
              <h3 className={heading}>Groups</h3>
              {rail.can_manage_groups ? (
                <button type="button" onClick={() => setNewGroup(true)} className="rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-ink" aria-label="New group" title="New group">
                  <Plus className="size-4" />
                </button>
              ) : null}
            </div>
            {groups.length ? groups.map(teamRow) : <p className="px-4 pb-1 text-xs text-subtle">{q ? "No groups match." : rail.can_manage_groups ? "No groups yet. Make one with +." : "You're not in any groups yet."}</p>}
            <hr className="mx-4 my-2 border-line/60" />
            <h3 className={heading}>Team</h3>
            {people.length ? people.map(teamRow) : <p className="px-4 pb-1 text-xs text-subtle">{q ? "No one matches." : "No one else on the team yet."}</p>}
          </section>
        ) : (
          <>
            {clientDms.length ? (
              <section aria-label="Client messages" className="border-b border-line py-1" data-rail-client-dms>
                <h3 className={heading}>Client messages</h3>
                {clientDms.map((d) => {
                  const key = dmKey(d);
                  return (
                    <Link key={d.conversation_id} href={`/agency/${agencyId}/chat?c=${d.sub_account_id}&dm=${d.user_id}`} aria-current={active === key ? "page" : undefined}
                      className={cn("flex w-full items-center gap-2 px-4 py-1.5 text-left hover:bg-surface-muted", active === key && "bg-brand-soft")} data-rail-client-dm={d.user_id}>
                      <span className="relative shrink-0">
                        <Avatar name={d.name} size="sm" />
                        {d.online ? <span className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-surface bg-success" aria-label="online" /> : null}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={cn("block truncate text-sm", d.unread ? "font-semibold text-ink" : "text-ink")}>{d.name} <span className="font-normal text-muted">· {d.client_name}</span></span>
                        {d.last ? <span className="block truncate text-xs text-muted">{preview(d.last)}</span> : null}
                      </span>
                      <Unread n={d.unread} />
                    </Link>
                  );
                })}
              </section>
            ) : null}
            <section aria-label="Client accounts" className="py-1">
              {clients.length || !others.length ? <h3 className={heading}>Clients</h3> : null}
              {clients.length ? (
                clients.map(clientRow)
              ) : others.length ? null : (
                <p className="px-4 py-3 text-sm text-muted">
                  {q ? "No client accounts match." : filter === "archived" ? "No archived clients." : !rail.clients.length ? (wide ? "No client accounts yet." : "You aren't assigned to any client accounts yet.") : filter === "unread" ? "All caught up." : filter === "active" ? "No active clients. Tap All to see everyone." : "No clients here."}
                </p>
              )}
              {others.length ? (
                <div data-rail-other-clients>
                  <h3 className={heading}>Other clients</h3>
                  {others.map(clientRow)}
                </div>
              ) : null}
            </section>
          </>
        )}
      </div>
      {newGroup ? <GroupDialog agencyId={agencyId} teammates={rail.teammates} me={rail.me} onClose={() => setNewGroup(false)} onDone={(id) => (setNewGroup(false), router.push(`/agency/${agencyId}/chat?team=group:${id}`))} /> : null}
    </nav>
  );
}

const STAGE_DOT: Record<CommStage, string> = { active: "bg-brand", launched: "bg-success", paused: "bg-warning", closed: "bg-muted" };

/** Make a group (the agency owner): a name and its members (only they see it). */
export function GroupDialog({ agencyId, teammates, me, onClose, onDone, edit }: {
  agencyId: string;
  teammates: { user_id: string; name: string }[];
  me: string;
  onClose: () => void;
  onDone: (id: string) => void;
  edit?: { id: string; name: string; members: string[]; save: (name: string, members: string[]) => Promise<{ ok?: boolean; error?: string }> };
}) {
  const [name, setName] = useState(edit?.name ?? "");
  const [members, setMembers] = useState<Set<string>>(new Set(edit?.members ?? [me]));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const people = [{ user_id: me, name: "You" }, ...teammates];
  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())} title={edit ? "Edit group" : "New group"} description="A private chat for some of your team. Only its members see it.">
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          const r = edit ? await edit.save(name, [...members]) : await createCommGroupAction(agencyId, name, [...members]);
          setBusy(false);
          if (!r.ok) return setError(r.error ?? "That didn't work.");
          onDone(edit ? edit.id : (r as { data: string }).data);
        }}
      >
        <label className="block text-sm font-medium text-ink">
          Name
          <Input className="mt-1" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required autoFocus placeholder="Design team" />
        </label>
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-ink">Members</legend>
          <div className="max-h-64 space-y-0.5 overflow-y-auto rounded-lg border border-line p-1">
            {people.map((p) => (
              <label key={p.user_id} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-surface-muted">
                <input type="checkbox" checked={members.has(p.user_id)} onChange={(e) => setMembers((cur) => { const next = new Set(cur); if (e.target.checked) next.add(p.user_id); else next.delete(p.user_id); return next; })} />
                <Avatar name={p.name} size="sm" /> {p.name}
              </label>
            ))}
          </div>
        </fieldset>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}><X /> Cancel</Button>
          <Button type="submit" disabled={busy}>{edit ? "Save" : <><Hash /> Create group</>}</Button>
        </div>
      </form>
    </Dialog>
  );
}
