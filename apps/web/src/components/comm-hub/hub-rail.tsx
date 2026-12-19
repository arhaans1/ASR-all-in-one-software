"use client";

import { COMM_TEAM_ROWS, commHubHref, commTeamRows, filterCommClients, type CommLast, type CommRail, type CommRailFilter, type CommSearchHit } from "@asr/core/comm-hub-client";
import { ChevronDown, ChevronRight, Hash, Lock, Plus, Search, Users, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { Avatar, Button, cn, Input } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { createCommGroupAction, openCommDmAction } from "./actions";
import { timeOf } from "./message-parts";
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
 * The Client Hub's left rail (docs/COMM-HUB.md "Rail"): search (clients, team and messages), All | My clients | Unread,
 * the TEAM section (Internal Team, groups and DMs; 6 rows, then "See more"), and every client account, newest message
 * first (WhatsApp-style). Live: a ping on `comm-rail-<agency>` refetches it.
 */
export function HubRail({ agencyId, initial, active, hidden }: { agencyId: string; initial: CommRail; active: string | null; hidden?: boolean }) {
  const router = useRouter();
  const [rail, setRail] = useState(initial);
  const [filter, setFilter] = useState<CommRailFilter>("all");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<CommSearchHit[]>([]);
  const [teamOpen, setTeamOpen] = useState(true);
  const [allTeam, setAllTeam] = useState(false);
  const [newGroup, setNewGroup] = useState(false);
  useEffect(() => setRail(initial), [initial]);

  const refresh = async () => {
    const res = await fetch(`/api/comm-hub/rail?agency=${agencyId}`, { cache: "no-store" }).catch(() => null);
    if (res?.ok) setRail((await res.json()) as CommRail);
  };
  const connected = useCommChannel(`comm-rail-${agencyId}`, { onChange: () => void refresh() });
  usePoll(() => void refresh(), connected);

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
  const team = useMemo(() => commTeamRows(rail).filter((r) => !q || r.name.toLowerCase().includes(q)), [rail, q]);
  const clients = filterCommClients(rail.clients, filter, query);
  const clientDms = (rail.client_dms ?? []).filter((d) => (filter !== "unread" || d.unread > 0) && (!q || `${d.name} ${d.client_name}`.toLowerCase().includes(q)));
  const shownTeam = allTeam || q ? team : team.slice(0, COMM_TEAM_ROWS);
  const teamUnread = team.reduce((n, r) => n + r.unread, 0);

  const openDm = async (userId: string) => {
    const r = await openCommDmAction(agencyId, userId);
    if (r.ok) router.push(`/agency/${agencyId}/chat?team=dm:${userId}`);
  };

  return (
    <nav aria-label="Chats" className={cn("flex min-h-0 flex-col border-line lg:w-80 lg:shrink-0 lg:border-r", hidden && "hidden lg:flex")}>
      <div className="space-y-2 border-b border-line p-3">
        <label className="relative block">
          <span className="sr-only">Search clients, team and messages</span>
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search clients, team, messages" className="pl-9" type="search" />
        </label>
        <div className="flex gap-1" role="group" aria-label="Show">
          {(["all", "mine", "unread"] as const).map((f) => (
            <button key={f} type="button" onClick={() => setFilter(f)} aria-pressed={filter === f} className={cn("rounded-full px-3 py-1 text-xs font-medium", filter === f ? "bg-ink text-surface" : "bg-surface-muted text-muted hover:text-ink")}>
              {f === "all" ? "All" : f === "mine" ? "My clients" : "Unread"}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {hits.length ? (
          <section aria-label="Messages" className="border-b border-line py-1">
            <h3 className="px-4 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">Messages</h3>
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
        {filter === "all" ? (
          <section aria-label="Team" className="border-b border-line py-1">
            <div className="flex items-center justify-between px-2">
              <button type="button" onClick={() => setTeamOpen(!teamOpen)} aria-expanded={teamOpen} className="flex flex-1 items-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-semibold tracking-wide text-muted uppercase hover:text-ink">
                {teamOpen ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />} Team
                {!teamOpen ? <Unread n={teamUnread} /> : null}
              </button>
              {rail.can_manage_groups ? (
                <button type="button" onClick={() => setNewGroup(true)} className="rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-ink" aria-label="New group" title="New group">
                  <Plus className="size-4" />
                </button>
              ) : null}
            </div>
            {teamOpen ? (
              <>
                {shownTeam.map((r) => {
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
                })}
                {!q && team.length > COMM_TEAM_ROWS ? (
                  <button type="button" onClick={() => setAllTeam(!allTeam)} className="px-4 py-1.5 text-xs font-medium text-brand hover:underline">
                    {allTeam ? "Show less" : `See more (${team.length - COMM_TEAM_ROWS})`}
                  </button>
                ) : null}
              </>
            ) : null}
          </section>
        ) : null}
        {filter !== "mine" && clientDms.length ? (
          <section aria-label="Client messages" className="border-b border-line py-1" data-rail-client-dms>
            <h3 className="px-4 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">Client messages</h3>
            {clientDms.map((d) => {
              const key = `cdm:${d.sub_account_id}:${d.user_id}`;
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
          <h3 className="px-4 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">Clients</h3>
          {clients.length ? (
            clients.map((c) => {
              const key = `client:${c.sub_account_id}`;
              return (
                <Link key={c.sub_account_id} href={`/agency/${agencyId}/chat?c=${c.sub_account_id}`} aria-current={active === key ? "page" : undefined} className={cn("flex items-center gap-2.5 px-4 py-2 hover:bg-surface-muted", active === key && "bg-brand-soft")} data-testid="comm-client-row">
                  <Avatar name={c.name} size="md" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className={cn("truncate text-sm", c.unread ? "font-semibold text-ink" : "font-medium text-ink")}>{c.name}</span>
                      <span className="shrink-0 text-[11px] text-subtle" suppressHydrationWarning>{shortWhen(c.last_message_at)}</span>
                    </span>
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs text-muted">{preview(c.last)}</span>
                      <Unread n={c.unread} />
                    </span>
                  </span>
                </Link>
              );
            })
          ) : (
            <p className="px-4 py-3 text-sm text-muted">{filter === "mine" ? "No clients where you're the Account Manager." : filter === "unread" ? "All caught up." : "No client accounts match."}</p>
          )}
        </section>
      </div>
      {newGroup ? <GroupDialog agencyId={agencyId} teammates={rail.teammates} me={rail.me} onClose={() => setNewGroup(false)} onDone={(id) => (setNewGroup(false), router.push(`/agency/${agencyId}/chat?team=group:${id}`))} /> : null}
    </nav>
  );
}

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
