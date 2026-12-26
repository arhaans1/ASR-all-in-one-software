"use client";

import { myTeamHref, type CommGroup, type CommMyTeam, type CommPerson } from "@asr/core/comm-hub-client";
import { Archive, ArchiveRestore, Hash, Headphones, Lock, Pencil, Plus, Settings2, SlidersHorizontal, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { Avatar, Button, cn, Input } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { archiveMyTeamChannelAction, createMyTeamChannelAction, listMyTeamChannelsAction, updateMyTeamChannelAction } from "./actions";
import { preview, shortWhen, Unread } from "./hub-rail";
import { commDelivered, paneOpen } from "./browser-rpc";
import { useMyTeamChannel } from "./my-team-live";
import { COMM_RAIL_READ, COMM_RAIL_REFRESH, type CommRailReadDetail } from "./rail-refresh";
import { usePoll } from "./use-comm-feed";

/**
 * Team Chat's My team (docs/COMM-HUB.md "My team"): the client account's own private chats. Only the account's own
 * people ever get any of this from the server; the agency's team doesn't, and doesn't see the tab.
 */

const MY_TEAM = "asr:my-team";
type Live = { team: CommMyTeam; unread: { agency: number; team: number } };

/**
 * Team Chat's two areas, for the account's own people. Keeps both unread counts live and hands every fresh copy of the
 * My team list to the list on the page. `alone`: a self-managed account, which has no chat with the agency
 * (docs/COMM-HUB.md "Self-managed accounts"): a title instead of the tabs, and where to ask the agency for help.
 */
export function TeamChatTabs({ subAccountId, me, tab, unread: initial, alone, className }: { subAccountId: string; me: string; tab: "team" | "agency"; unread: { agency: number; team: number }; alone?: { agency: string; support: boolean } | null; className?: string }) {
  const [unread, setUnread] = useState(initial);
  useEffect(() => setUnread(initial), [initial]);
  const asked = useRef(0);
  const refresh = async () => {
    const n = ++asked.current;
    const res = await fetch(`/api/comm-hub/my-team?account=${subAccountId}`, { cache: "no-store" }).catch(() => null);
    const live = res?.ok ? ((await res.json().catch(() => null)) as Live | null) : null;
    if (!live || n !== asked.current) return;
    setUnread(live.unread);
    window.dispatchEvent(new CustomEvent<CommMyTeam>(MY_TEAM, { detail: live.team }));
  };
  const connected = useMyTeamChannel(me, { onChange: () => void refresh(), onPing: (id) => !paneOpen(id) && commDelivered(me, id) });
  usePoll(() => void refresh(), connected);
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    const on = () => void latest.current();
    const onVisible = () => document.visibilityState === "visible" && on();
    const onRead = (e: Event) => (e as CustomEvent<CommRailReadDetail>).detail.saved && on();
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
  }, []);
  if (alone) {
    return (
      <header className={cn("flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line bg-surface px-3 py-2 sm:px-4", className)} data-team-chat-alone>
        <div className="min-w-0">
          <h2 className="font-semibold text-ink">Team Chat</h2>
          <p className="text-xs text-muted">Chat with the people on your account</p>
        </div>
        {alone.support ? (
          <p className="min-w-0 text-xs text-muted">
            Need help from {alone.agency}? <Link href={`/s/${subAccountId}/help/tickets/new`} className="font-medium whitespace-nowrap text-brand hover:underline">Open a support ticket</Link>
          </p>
        ) : null}
      </header>
    );
  }
  const tabs = [
    { key: "agency", label: "Agency", href: `/s/${subAccountId}/team-chat`, n: unread.agency },
    { key: "team", label: "My team", href: myTeamHref(subAccountId), n: unread.team },
  ];
  return (
    <nav aria-label="Agency or My team" className={cn("shrink-0 border-b border-line bg-surface px-3 py-2 sm:px-4", className)} data-team-chat-tabs>
      <div className="flex gap-1 rounded-xl bg-surface-muted p-1 sm:w-fit">
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={t.href}
            aria-current={t.key === tab ? "page" : undefined}
            data-team-chat-tab={t.key}
            className={cn("inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-5 py-1.5 text-sm font-medium whitespace-nowrap sm:min-w-32", t.key === tab ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink")}
          >
            {t.label} <Unread n={t.n} />
          </Link>
        ))}
      </div>
    </nav>
  );
}

/** The My team list: the person's channels, then everyone else on the account. */
export function MyTeamRail({ subAccountId, initial, active, className }: { subAccountId: string; initial: CommMyTeam; /** The open chat. */ active: string | null; className?: string }) {
  const router = useRouter();
  const [team, setTeam] = useState(initial);
  const [adding, setAdding] = useState(false);
  const [managing, setManaging] = useState(false);
  // Chats opened whose read isn't saved yet: shown read until a copy made after the save arrives.
  const reading = useRef(new Map<string, number>());
  const read = (t: CommMyTeam, id: string, left: number): CommMyTeam => {
    const row = <T extends { conversation_id: string | null; unread: number }>(r: T): T => (r.conversation_id === id && r.unread > left ? { ...r, unread: left } : r);
    return { ...t, channels: t.channels.map(row), teammates: t.teammates.map(row) };
  };
  const withReads = (t: CommMyTeam) => [...reading.current].reduce((acc, [id, left]) => read(acc, id, left), t);
  useEffect(() => {
    setTeam(withReads(initial));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- withReads only reads a ref
  }, [initial]);
  useEffect(() => {
    const onFresh = (e: Event) => setTeam(withReads((e as CustomEvent<CommMyTeam>).detail));
    const onRead = (e: Event) => {
      const d = (e as CustomEvent<CommRailReadDetail>).detail;
      if (d.saved) return void reading.current.delete(d.conversationId);
      reading.current.set(d.conversationId, d.left);
      setTeam((cur) => read(cur, d.conversationId, d.left));
    };
    window.addEventListener(MY_TEAM, onFresh);
    window.addEventListener(COMM_RAIL_READ, onRead);
    return () => {
      window.removeEventListener(MY_TEAM, onFresh);
      window.removeEventListener(COMM_RAIL_READ, onRead);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- withReads and read only use a ref
  }, []);

  const row = "flex items-center gap-3 rounded-lg px-2.5 py-2 hover:bg-surface-muted";
  return (
    <aside className={cn("min-h-0 flex-col overflow-y-auto bg-surface p-2 lg:shrink-0 lg:border-r lg:border-line", className)} aria-label="My team" data-my-team-rail>
      <p className="mx-2 mt-1 mb-2 flex items-start gap-2 text-xs text-muted">
        <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden /> Private to your team. Your agency can&apos;t see anything here.
      </p>
      <div className="flex items-center justify-between px-2.5 pt-1 pb-1">
        <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">Channels</h3>
        {team.can_manage ? (
          <span className="flex items-center gap-0.5">
            <button type="button" onClick={() => setManaging(true)} className="rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-ink" aria-label="Manage channels" title="Manage channels"><SlidersHorizontal className="size-4" /></button>
            <button type="button" onClick={() => setAdding(true)} className="rounded-md p-1.5 text-muted hover:bg-surface-muted hover:text-ink" aria-label="New channel" title="New channel"><Plus className="size-4" /></button>
          </span>
        ) : null}
      </div>
      {team.channels.length ? (
        <ul>
          {team.channels.map((c) => (
            <li key={c.conversation_id}>
              <Link href={myTeamHref(subAccountId, { channel: c.conversation_id })} aria-current={active === c.conversation_id ? "page" : undefined} className={cn(row, active === c.conversation_id && "bg-brand-soft hover:bg-brand-soft")} data-my-channel={c.conversation_id}>
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-muted text-muted"><Hash className="size-4" /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className={cn("truncate text-sm text-ink", c.unread ? "font-semibold" : "font-medium")}>{c.name}</span>
                    {c.on_huddle ? <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium text-success" aria-label={`${c.on_huddle} in a huddle`}><Headphones className="size-3.5" /> {c.on_huddle}</span> : null}
                    <span className="ml-auto shrink-0 text-[11px] text-subtle" suppressHydrationWarning>{shortWhen(c.last_message_at)}</span>
                  </span>
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-muted">{c.last ? preview({ ...c.last, topic: null }) : `${c.members} ${c.members === 1 ? "member" : "members"}`}</span>
                    <Unread n={c.unread} />
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="px-2.5 pb-2 text-sm text-muted" data-my-team-empty>
          {team.can_manage ? (
            <>
              <p>No channels yet. Make one and choose who&apos;s in it.</p>
              <Button type="button" size="sm" variant="secondary" className="mt-2" onClick={() => setAdding(true)}><Plus /> New channel</Button>
            </>
          ) : (
            <p>You&apos;re not in any channels yet. Your account&apos;s owner or admins can add you.</p>
          )}
        </div>
      )}
      <h3 className="px-2.5 pt-4 pb-1 text-xs font-semibold tracking-wide text-muted uppercase">Direct messages</h3>
      {team.teammates.length ? (
        <ul>
          {team.teammates.map((p) => (
            <li key={p.user_id}>
              <Link href={myTeamHref(subAccountId, { user: p.user_id })} aria-current={!!p.conversation_id && active === p.conversation_id ? "page" : undefined} className={cn(row, !!p.conversation_id && active === p.conversation_id && "bg-brand-soft hover:bg-brand-soft")} data-my-teammate={p.user_id}>
                <span className="relative shrink-0">
                  <Avatar name={p.name} size="md" />
                  {p.online ? <span className="absolute -right-0.5 -bottom-0.5 size-3 rounded-full border-2 border-surface bg-success" aria-label="online" /> : null}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className={cn("truncate text-sm text-ink", p.unread ? "font-semibold" : "font-medium")}>{p.name}</span>
                    <span className="shrink-0 text-[11px] text-subtle" suppressHydrationWarning>{shortWhen(p.last_message_at)}</span>
                  </span>
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-muted">{p.last ? preview({ ...p.last, topic: null, author: p.last.author === p.name ? null : p.last.author }) : p.role}</span>
                    <Unread n={p.unread} />
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-2.5 text-sm text-muted">Nobody else is on your account yet. People you add under Settings → Team show up here.</p>
      )}
      {adding ? (
        <ChannelDialog
          subAccountId={subAccountId}
          me={team.me}
          people={team.teammates.map((p) => ({ id: p.user_id, name: p.name, role: p.role }))}
          onClose={() => setAdding(false)}
          onDone={(id) => {
            setAdding(false);
            router.push(myTeamHref(subAccountId, { channel: id }));
            router.refresh();
          }}
        />
      ) : null}
      {managing ? <ManageChannels subAccountId={subAccountId} team={team} onClose={() => (setManaging(false), router.refresh())} /> : null}
    </aside>
  );
}

type Pick = { id: string; name: string; role: string };

/** Makes a channel, or changes one's name and who's in it. The owner or admin picks every person; nobody is added for them. */
function ChannelDialog({ subAccountId, me, people, edit, onClose, onDone }: { subAccountId: string; me: string; people: Pick[]; edit?: { id: string; name: string; members: string[] }; onClose: () => void; onDone: (id: string) => void }) {
  const [name, setName] = useState(edit?.name ?? "");
  const [chosen, setChosen] = useState<Set<string>>(new Set(edit?.members ?? [me]));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toggle = (id: string, on: boolean) =>
    setChosen((cur) => {
      const next = new Set(cur);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())} title={edit ? `Edit #${edit.name}` : "New channel"} description="Only the people you pick can see and join this channel.">
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          const r = edit ? await updateMyTeamChannelAction(edit.id, name, [...chosen]) : await createMyTeamChannelAction(subAccountId, name, [...chosen]);
          setBusy(false);
          if (!r.ok) return setError(r.error);
          onDone(edit ? edit.id : (r.data as string));
        }}
      >
        <label className="block text-sm font-medium text-ink">
          Name
          <span className="mt-1 flex items-center gap-1">
            <Hash className="size-4 text-muted" />
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required autoFocus placeholder="sales" />
          </span>
        </label>
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-ink">Members <span className="font-normal text-muted">({chosen.size})</span></legend>
          <div className="max-h-64 space-y-0.5 overflow-y-auto rounded-lg border border-line p-1">
            {[{ id: me, name: "You", role: "" }, ...people].map((p) => (
              <label key={p.id} className="flex items-center gap-2.5 rounded-md px-2 py-2 text-sm hover:bg-surface-muted" data-pick-member={p.id}>
                <input type="checkbox" checked={chosen.has(p.id)} onChange={(e) => toggle(p.id, e.target.checked)} />
                <Avatar name={p.name} size="sm" />
                <span className="min-w-0 flex-1 truncate text-ink">{p.name}</span>
                <span className="shrink-0 text-xs text-muted">{p.role}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}><X /> Cancel</Button>
          <Button type="submit" disabled={busy || !chosen.size}>{edit ? "Save" : <><Plus /> Create channel</>}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Every channel of the account, for its owner and admins: edit, archive, bring back. */
function ManageChannels({ subAccountId, team, onClose }: { subAccountId: string; team: CommMyTeam; onClose: () => void }) {
  const [list, setList] = useState<CommGroup[] | null>(null);
  const [editing, setEditing] = useState<CommGroup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    const r = await listMyTeamChannelsAction(subAccountId);
    if (r.ok) setList(r.data);
    else setError(r.error);
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it opens
  }, []);
  if (editing) {
    return (
      <ChannelDialog
        subAccountId={subAccountId}
        me={team.me}
        people={team.teammates.map((p) => ({ id: p.user_id, name: p.name, role: p.role }))}
        edit={{ id: editing.id, name: editing.name, members: editing.members }}
        onClose={() => setEditing(null)}
        onDone={() => (setEditing(null), void load())}
      />
    );
  }
  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())} title="Manage channels" description="Every channel on your account, archived ones too. Being listed here doesn't let you read a channel you're not in.">
      {error ? <p role="alert" className="mb-2 text-sm text-danger">{error}</p> : null}
      {!list && !error ? <p className="text-sm text-muted">Loading…</p> : null}
      {list?.length === 0 ? <p className="text-sm text-muted">No channels yet.</p> : null}
      <ul className="max-h-96 divide-y divide-line overflow-y-auto">
        {list?.map((c) => (
          <li key={c.id} className="flex items-center gap-2 py-2" data-manage-channel={c.id}>
            <span className="min-w-0 flex-1">
              <span className={cn("block truncate text-sm font-medium", c.archived ? "text-muted" : "text-ink")}>#{c.name}</span>
              <span className="block text-xs text-muted">{c.archived ? "Archived" : `${c.members.length} ${c.members.length === 1 ? "member" : "members"}`}</span>
            </span>
            {c.archived ? null : <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(c)} aria-label={`Edit #${c.name}`}><Pencil /> Edit</Button>}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={c.archived ? `Bring back #${c.name}` : `Archive #${c.name}`}
              onClick={async () => {
                const r = await archiveMyTeamChannelAction(c.id, !c.archived);
                setError(r.ok ? null : r.error);
                void load();
              }}
            >
              {c.archived ? <><ArchiveRestore /> Bring back</> : <><Archive /> Archive</>}
            </Button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

/** The open channel's settings, in its header (the account's owner and admins). */
export function ChannelSettings({ subAccountId, me, channel, people, team }: { subAccountId: string; me: string; channel: { id: string; name: string }; people: CommPerson[]; team: CommMyTeam }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="rounded-lg p-2 text-muted hover:bg-surface-muted hover:text-ink" aria-label="Channel settings" title="Channel settings"><Settings2 className="size-4" /></button>
      {open ? (
        <ChannelDialog
          subAccountId={subAccountId}
          me={me}
          people={team.teammates.map((p) => ({ id: p.user_id, name: p.name, role: p.role }))}
          edit={{ ...channel, members: people.filter((p) => p.current).map((p) => p.id) }}
          onClose={() => setOpen(false)}
          onDone={() => {
            setOpen(false);
            router.refresh();
          }}
        />
      ) : null}
    </>
  );
}
