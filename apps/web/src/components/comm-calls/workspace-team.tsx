"use client";

import { CALL_MAX_PEOPLE, describeWorkspaceCall, type WorkspaceCall } from "@asr/core/comm-calls-client";
import { commHubHref, commOnline, type WorkspaceTeam } from "@asr/core/comm-hub-client";
import { ChevronDown, Headphones, MessageSquare, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Users, Video } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { IntentLink as Link } from "@/components/intent-link";
import { Avatar, Button, Checkbox, cn, EmptyState } from "@/components/ui";
import { Dialog, DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { PresenceDot, SeenLabel, useNow } from "@/components/comm-hub/presence";
import { workspaceTeamAction } from "./actions";
import { useCalls } from "./call-dock";

/**
 * An internal workspace's Team Chat (docs/COMM-HUB.md "Internal workspaces"): the "My Team" menu in its header and its
 * Calls tab. The list is the people added to the workspace itself, from the database: the agency-wide team isn't on it.
 */

type Member = WorkspaceTeam["people"][number];
const ICON = "grid size-8 shrink-0 place-items-center rounded-full p-0 data-[highlighted]:bg-line";

/** "My Team": everyone on the workspace with Message, Call and Video, and a huddle or a group call for several at once. */
export function MyTeamMenu({ agencyId, subAccountId, conversationId, me, initial, hub = false }: {
  agencyId: string;
  subAccountId: string;
  /** The workspace's shared chat, where its huddle is. */
  conversationId: string;
  me: string;
  initial: WorkspaceTeam;
  /** In the agency's Client Hub: messages open there. */
  hub?: boolean;
}) {
  const calls = useCalls();
  const now = useNow();
  const [team, setTeam] = useState(initial);
  const [grouping, setGrouping] = useState(false);
  const online = team.people.filter((p) => p.online && p.id !== me).length;
  const others = team.people.filter((p) => p.id !== me);
  const canCall = team.on && !!calls && others.length > 0;
  const refresh = async () => {
    const r = await workspaceTeamAction(subAccountId);
    if (r.ok && r.data) setTeam(r.data);
  };
  const onError = (message: string) => void toast.error(message);
  const ring = (p: Member, video = false) => void calls?.callWorkspace(subAccountId, [p], { video, onError });
  const dm = (id: string) => (hub ? commHubHref(agencyId, { kind: "client_dm", id: "", subAccountId, otherUserId: id }) : `/s/${subAccountId}/team-chat?dm=${id}`);
  return (
    <>
      <DropdownMenu
        className="w-80 max-w-[calc(100vw-1rem)]"
        onOpenChange={(open) => open && void refresh()}
        trigger={
          <Button size="sm" variant="secondary" data-my-team-menu aria-label={`My Team, ${team.people.length} ${team.people.length === 1 ? "person" : "people"}${online ? `, ${online} online` : ""}`}>
            <Users /> <span className="whitespace-nowrap">My Team</span>
            <span className="tabular-nums text-muted" data-my-team-count>{team.people.length}</span>
            {online ? <span className="size-2 rounded-full bg-success" aria-hidden /> : null}
            <ChevronDown className="size-3.5 max-sm:hidden" aria-hidden />
          </Button>
        }
      >
        {canCall ? (
          <>
            <DropdownItem onSelect={() => void calls.joinHuddle(conversationId, { title: "Team Chat", onError })} disabled={calls.busy} asChild>
              <button type="button" className="w-full text-left" data-my-team-huddle>
                <Headphones />
                <span><span className="block font-medium">Start huddle</span><span className="block text-xs text-muted">Or join the one that's on</span></span>
              </button>
            </DropdownItem>
            <DropdownItem onSelect={() => setGrouping(true)} disabled={calls.busy} asChild>
              <button type="button" className="w-full text-left" data-my-team-group>
                <Phone />
                <span><span className="block font-medium">Group call</span><span className="block text-xs text-muted">Pick who to ring</span></span>
              </button>
            </DropdownItem>
            <DropdownSeparator />
          </>
        ) : null}
        {team.people.map((p) => (
          <div key={p.id} className="flex items-center gap-2 px-2 py-1.5" data-my-team-member={p.id}>
            <Face p={p} online={p.id === me || (now === null ? p.online : commOnline(p.last_seen_at, now))} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-ink">{p.name}{p.id === me ? " (you)" : ""}</span>
              <span className="block truncate text-xs text-muted">{p.busy && p.id !== me ? "On a call" : p.role}</span>
              <SeenLabel lastSeenAt={p.last_seen_at} now={now} self={p.id === me} className="block truncate text-xs" />
            </span>
            {team.on && p.id !== me ? (
              <span className="flex shrink-0">
                <DropdownItem asChild className={ICON}>
                  <Link href={dm(p.id)} aria-label={`Message ${p.name}`} title={`Message ${p.name}`} data-my-team-message={p.id}><MessageSquare /></Link>
                </DropdownItem>
                {calls ? (
                  <>
                    <DropdownItem asChild className={ICON} disabled={calls.busy || p.busy} onSelect={() => ring(p)}>
                      <button type="button" aria-label={`Call ${p.name}`} title={`Call ${p.name}`} data-my-team-call={p.id}><Phone /></button>
                    </DropdownItem>
                    <DropdownItem asChild className={ICON} disabled={calls.busy || p.busy} onSelect={() => ring(p, true)}>
                      <button type="button" aria-label={`Video call ${p.name}`} title={`Video call ${p.name}`} data-my-team-video={p.id}><Video /></button>
                    </DropdownItem>
                  </>
                ) : null}
              </span>
            ) : null}
          </div>
        ))}
        {others.length ? null : <p className="px-2 py-1.5 text-xs text-muted">{team.people.length ? "Nobody else is on this team yet." : "Nobody is on this team yet."} People you add on the Team page show up here.</p>}
      </DropdownMenu>
      {grouping ? (
        <GroupCallDialog
          people={others}
          onClose={() => setGrouping(false)}
          onCall={(people) => {
            setGrouping(false);
            void calls?.callWorkspace(subAccountId, people, { onError });
          }}
        />
      ) : null}
    </>
  );
}

function Face({ p, online = p.online }: { p: Member; online?: boolean }) {
  return (
    <span className="relative shrink-0">
      <Avatar name={p.name} size="sm" />
      <PresenceDot online={online} />
    </span>
  );
}

/** Whom to ring together. More people can be added with + once the call is on. */
function GroupCallDialog({ people, onClose, onCall }: { people: Member[]; onClose: () => void; onCall: (people: Member[]) => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const most = CALL_MAX_PEOPLE - 1;
  return (
    <Dialog open onOpenChange={(o) => (o ? null : onClose())} title="Group call" description={`Pick who to ring, up to ${most} people. You can add others with + during the call.`}>
      <form
        className="space-y-4"
        data-group-call
        onSubmit={(e) => {
          e.preventDefault();
          if (picked.length) onCall(people.filter((p) => picked.includes(p.id)));
        }}
      >
        <ul className="max-h-80 space-y-1 overflow-y-auto">
          {people.map((p) => {
            const on = picked.includes(p.id);
            return (
              <li key={p.id}>
                <Checkbox
                  className="w-full rounded-lg px-2 py-1.5 hover:bg-surface-muted"
                  data-group-pick={p.id}
                  checked={on}
                  disabled={p.busy || (!on && picked.length >= most)}
                  onChange={() => setPicked(on ? picked.filter((x) => x !== p.id) : [...picked, p.id])}
                  label={
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <Face p={p} />
                      <span className="min-w-0 flex-1 truncate">{p.name}</span>
                      <span className="shrink-0 text-xs text-muted">{p.busy ? "On a call" : p.online ? "Online" : "Offline"}</span>
                    </span>
                  }
                />
              </li>
            );
          })}
        </ul>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!picked.length} data-group-start><Phone /> {picked.length > 1 ? `Call ${picked.length} people` : "Call"}</Button>
        </div>
      </form>
    </Dialog>
  );
}

// The same clock as the chat's times (India), so the server and the browser agree.
const WHEN = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** The workspace's Calls tab: the 1:1 calls, group calls and huddles you were on or missed, with Call back / Call again. */
export function WorkspaceCallLog({ entries, me, subAccountId, team }: { entries: WorkspaceCall[]; me: string; subAccountId: string; team: WorkspaceTeam | null }) {
  const calls = useCalls();
  if (!entries.length) return <EmptyState icon={Phone} title="No calls yet">Your calls, group calls and huddles with the team show up here.</EmptyState>;
  return (
    <ul className="mx-auto max-w-3xl divide-y divide-line rounded-xl border border-line bg-surface" data-workspace-calls>
      {entries.map((c) => {
        const d = describeWorkspaceCall(c, me);
        const others = c.people.filter((p) => p.id !== me);
        const Icon = c.kind === "huddle" ? Headphones : d.missed ? PhoneMissed : d.outgoing ? PhoneOutgoing : PhoneIncoming;
        // Only people still on the team can be rung.
        const again = team?.on && c.endedAt && c.kind !== "huddle" ? others.filter((p) => team.people.some((t) => t.id === p.id)).slice(0, CALL_MAX_PEOPLE - 1) : [];
        return (
          <li key={c.id} className="flex items-center gap-3 px-3 py-2.5 sm:px-4" data-workspace-call={c.kind}>
            {c.kind === "direct" && others[0] ? <Avatar name={others[0].name} size="md" /> : <span className="grid size-9 shrink-0 place-items-center rounded-full bg-brand-soft text-brand">{c.kind === "huddle" ? <Headphones className="size-4" /> : <Users className="size-4" />}</span>}
            <div className="min-w-0 flex-1">
              <p className={cn("truncate text-sm font-medium", d.missed ? "text-danger" : "text-ink")}>{d.title}</p>
              <p className="flex items-center gap-1.5 text-xs text-muted">
                <Icon className={cn("size-3.5 shrink-0", d.missed && "text-danger")} aria-hidden />
                <span>{d.detail}</span>
                <span className="text-subtle">· {WHEN.format(new Date(c.createdAt))}</span>
              </p>
            </div>
            {again.length && calls ? (
              <button
                type="button"
                onClick={() => void calls.callWorkspace(subAccountId, again, { onError: (m) => void toast.error(m) })}
                disabled={calls.busy}
                className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-success/10 text-success hover:bg-success/20 disabled:opacity-50"
                aria-label={again.length === 1 ? `Call ${again[0]!.name} back` : "Call this group again"}
                title={again.length === 1 ? `Call ${again[0]!.name}` : "Call this group again"}
                data-call-back
              >
                <Phone className="size-4" />
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
