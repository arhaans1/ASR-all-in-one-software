"use client";

import type { CommClientDm } from "@asr/core/comm-hub-client";
import { useRouter } from "next/navigation";
import { IntentLink as Link } from "@/components/intent-link";
import { Avatar, cn } from "@/components/ui";
import { preview, shortWhen, Unread } from "./hub-rail";
import { commDelivered } from "./browser-rpc";
import { useCommChannel, usePoll } from "./use-comm-feed";

/**
 * The client's Messages list in Team Chat (docs/COMM-HUB.md "Direct messages with clients"): everyone on the agency's
 * team (on an internal workspace: everyone on its own team), newest conversation first, the Account Manager marked. Each row opens a DM only the two people see. Live: a
 * ping on `comm-user-<me>` (sent for every message in the person's client DMs) refreshes the page.
 */
export function ClientDmList({ base, me, people }: { base: string; me: string; people: CommClientDm[] }) {
  const router = useRouter();
  const connected = useCommChannel(`comm-user-${me}`, { onChange: () => router.refresh(), onPing: (id) => commDelivered(me, id) });
  usePoll(() => router.refresh(), connected);
  if (!people.length) return <p className="p-6 text-center text-sm text-muted">No one on the team to message yet.</p>;
  return (
    <ul className="divide-y divide-line" data-client-dms>
      {people.map((p) => (
        <li key={p.user_id}>
          <Link href={`${base}?dm=${p.user_id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-surface-muted" data-client-dm={p.user_id}>
            <span className="relative shrink-0">
              <Avatar name={p.name} size="md" />
              {p.online ? <span className="absolute -right-0.5 -bottom-0.5 size-3 rounded-full border-2 border-surface bg-success" aria-label="online" /> : null}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className={cn("truncate text-sm", p.unread ? "font-semibold text-ink" : "font-medium text-ink")}>
                  {p.name}
                  {p.manager ? <span className="ml-2 rounded-full bg-brand-soft px-2 py-0.5 text-[11px] font-medium text-brand">Account Manager</span> : null}
                  {p.role ? <span className="ml-2 text-xs font-normal text-muted">{p.role}</span> : null}
                </span>
                <span className="shrink-0 text-[11px] text-subtle" suppressHydrationWarning>{shortWhen(p.last_message_at)}</span>
              </span>
              <span className="flex items-center justify-between gap-2">
                <span className="truncate text-xs text-muted">{p.last ? preview(p.last.author === p.name ? { ...p.last, author: null } : p.last) : "Send a private message"}</span>
                <Unread n={p.unread} />
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
