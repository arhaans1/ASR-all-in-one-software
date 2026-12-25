"use client";

import { commHubHref, isTeamDmKind, myTeamHref, type CommConversation, type CommPerson } from "@asr/core/comm-hub-client";
import { MessageSquare, Phone } from "lucide-react";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { Avatar, cn } from "@/components/ui";
import { DropdownItem, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { useCommExtensions, useCommPane } from "./message-parts";

/**
 * Where "Message" goes for this viewer (docs/COMM-HUB.md "Direct messages with clients"): the team messages a teammate
 * (a DM) or one of the client's people (a client DM, private to the two); the client's people message someone on the
 * agency's team, and each other in My team. On an internal workspace everyone messages the people on its team (`hub`: from
 * the Client Hub, not its Team Chat). Null: no DM with this person (or you're already in it).
 */
export function personDmHref(conv: CommConversation, me: string, p: CommPerson, hub = true): string | null {
  if (p.id === me || !p.current) return null;
  if ((isTeamDmKind(conv.kind) || conv.kind === "client_dm") && conv.otherUserId === p.id) return null;
  if (conv.internal && conv.subAccountId) {
    if (p.side !== "account") return null;
    return hub ? commHubHref(conv.agencyId, { kind: "client_dm", id: "", subAccountId: conv.subAccountId, otherUserId: p.id }) : `/s/${conv.subAccountId}/team-chat?dm=${p.id}`;
  }
  const mine = conv.people.find((x) => x.id === me)?.side;
  if (mine === "agency" && p.side === "agency") return commHubHref(conv.agencyId, { kind: "dm", id: "", otherUserId: p.id });
  if (mine === "agency" && p.side === "client" && conv.subAccountId) return commHubHref(conv.agencyId, { kind: "client_dm", id: "", subAccountId: conv.subAccountId, otherUserId: p.id });
  if (mine === "client" && p.side === "agency" && conv.subAccountId) return `/s/${conv.subAccountId}/team-chat?dm=${p.id}`;
  if (mine === "account" && p.side === "account" && conv.subAccountId) return myTeamHref(conv.subAccountId, { user: p.id });
  return null;
}

/** A person's card in a chat (tap their picture or name): who they are, and Message / Call when you can. */
export function PersonMenu({ person, conv, me, children, label }: { person: CommPerson | undefined; conv: CommConversation; me: string; children: ReactNode; label: string }) {
  const router = useRouter();
  const ext = useCommExtensions();
  const pane = useCommPane();
  if (!person || person.id === me) return <>{children}</>;
  const dm = personDmHref(conv, me, person, !pane?.clientView);
  const call = person.current ? (ext.callPerson?.(person) ?? null) : null;
  return (
    <DropdownMenu
      align="start"
      className="min-w-64"
      trigger={
        <button type="button" className="rounded-md text-left focus-visible:outline-2 focus-visible:outline-brand" aria-label={label} data-person={person.id}>
          {children}
        </button>
      }
    >
      <div className="flex items-center gap-3 px-2 py-2" data-person-card={person.id}>
        <span className="relative shrink-0">
          <Avatar name={person.name} size="md" />
          {person.online ? <span className="absolute -right-0.5 -bottom-0.5 size-3 rounded-full border-2 border-surface bg-success" aria-label="online" /> : null}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm font-semibold text-ink">{person.name}</span>
          {person.label ? <span className={cn("block truncate text-xs", person.side === "agency" ? "text-brand" : "text-muted")}>{person.label}</span> : null}
          <span className="block text-xs text-subtle">{!person.current ? (conv.internal && person.side === "agency" ? "Not on this workspace's team" : "No longer here") : person.online ? "Online" : "Offline"}</span>
        </span>
      </div>
      {dm || call ? <DropdownSeparator /> : null}
      {dm ? (
        <DropdownItem onSelect={() => router.push(dm)} data-person-message>
          <MessageSquare /> Message {person.name.split(" ")[0]}
        </DropdownItem>
      ) : null}
      {call ? (
        <DropdownItem onSelect={call} data-person-call>
          <Phone /> Call {person.name.split(" ")[0]}
        </DropdownItem>
      ) : null}
    </DropdownMenu>
  );
}
