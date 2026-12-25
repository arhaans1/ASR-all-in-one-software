"use client";

import type { TierBadge as Badge } from "@asr/core";
import { lastMessagePreview, presenceLabel, type Inbox, type InboxThread } from "@asr/core/member-messages-view";
import { Archive, BellOff, MessageCircle, Pin, Search, SquarePen } from "lucide-react";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { loadInboxAction } from "../../messages/actions";
import { TierBadge } from "../tier-badge";
import { field, iconBtn, listTime, primaryBtn, ThreadFace } from "./bits";
import { MESSAGES_CHANGED, useLiveTopic } from "./live";

type Filter = "all" | "unread" | "groups" | "archived";

/**
 * Messages' frame (docs/COMMUNITY.md "Messages"): on desktop the conversation list (about 320 px) beside the open
 * conversation, in a centre about 1000 px wide; on phones the list on its own, and a conversation full screen. The
 * list stays live: a ping on the member's inbox topic, a slow poll, and a refresh when a thread here was read.
 */
export function MessagesFrame({ sub, base, initial, tiers: initialTiers, children }: { sub: string; base: string; initial: Inbox; tiers: Record<string, Badge>; children: ReactNode }) {
  const pathname = usePathname();
  const home = `${base}/messages`;
  const open = pathname !== home && pathname !== `${home}/`;
  const openId = open ? (pathname.slice(home.length + 1).split("/")[0] ?? null) : null;
  const [inbox, setInbox] = useState(initial);
  const [tiers, setTiers] = useState(initialTiers);
  useEffect(() => {
    setInbox(initial);
    setTiers(initialTiers);
  }, [initial, initialTiers]);

  const busy = useRef(false);
  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const r = await loadInboxAction(sub);
      if (r.ok) {
        setInbox(r.data.inbox);
        setTiers(r.data.tiers);
      }
    } finally {
      busy.current = false;
    }
  }, [sub]);
  useLiveTopic(inbox.inbox_topic ? `mi-${inbox.inbox_topic}` : null, refresh);
  useEffect(() => {
    const on = () => void refresh();
    window.addEventListener(MESSAGES_CHANGED, on);
    return () => window.removeEventListener(MESSAGES_CHANGED, on);
  }, [refresh]);

  return (
    <div data-messages className="mx-auto w-full max-w-[1000px] lg:px-6 lg:pt-6">
      <div className="lg:grid lg:h-[calc(100dvh-4rem-1.5rem-env(safe-area-inset-top))] lg:grid-cols-[320px_minmax(0,1fr)] lg:gap-4">
        <section aria-label="Conversations" data-messages-list className={`${open ? "hidden lg:flex" : "flex"} min-h-0 flex-col max-lg:m-2 max-lg:rounded-[calc(var(--radius-card,16px)+4px)] max-lg:border max-lg:border-[var(--border)] max-lg:bg-[var(--sheet)] lg:overflow-hidden lg:rounded-[var(--radius-card,16px)] lg:border lg:border-[var(--border)] lg:bg-[var(--surface)]`}>
          <InboxList base={base} inbox={inbox} tiers={tiers} openId={openId} />
        </section>
        <div className={`${open ? "block" : "hidden lg:block"} min-h-0 min-w-0 lg:h-full`}>{children}</div>
      </div>
    </div>
  );
}

function InboxList({ base, inbox, tiers, openId }: { base: string; inbox: Inbox; tiers: Record<string, Badge>; openId: string | null }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [q, setQ] = useState("");
  const archivedCount = inbox.threads.filter((t) => t.archived).length;
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return inbox.threads
      .filter((t) => (filter === "archived" ? t.archived : !t.archived))
      .filter((t) => (filter === "unread" ? t.unread > 0 : filter === "groups" ? t.kind === "group" : true))
      .filter((t) => !needle || t.title.toLowerCase().includes(needle));
  }, [inbox.threads, filter, q]);
  const filters: { key: Filter; label: string }[] = [
    { key: "all", label: "All" },
    { key: "unread", label: "Unread" },
    { key: "groups", label: "Groups" },
  ];

  return (
    <>
      <div className="space-y-3 px-4 pt-4 pb-3 sm:px-6 lg:px-4">
        <div className="flex items-center justify-between gap-2">
          <h1 className="text-2xl leading-tight font-bold tracking-tight">{filter === "archived" ? "Archived" : "Messages"}</h1>
          <Link href={`${base}/messages/new`} scroll={false} aria-label="New message" title="New message" data-new-message className={`${iconBtn} text-[var(--primary-ink)]`}>
            <SquarePen className="size-5" aria-hidden="true" />
          </Link>
        </div>
        <label className="relative block">
          <span className="sr-only">Search conversations</span>
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className={`${field} pl-9`} />
        </label>
        {filter === "archived" ? (
          <button type="button" onClick={() => setFilter("all")} className="h-11 text-sm font-medium text-[var(--link)] hover:underline lg:h-8">
            ← All conversations
          </button>
        ) : (
          <div role="group" aria-label="Show" className="flex gap-1.5">
            {filters.map((f) => (
              <button
                key={f.key}
                type="button"
                aria-pressed={filter === f.key}
                onClick={() => setFilter(f.key)}
                className={`h-9 rounded-full px-3.5 text-sm transition-colors duration-150 motion-reduce:transition-none ${filter === f.key ? "bg-[var(--primary-soft)] font-semibold text-[var(--primary-ink)]" : "font-medium text-[var(--muted)] hover:bg-[var(--surface-alt)]"}`}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4 sm:px-4 lg:px-2">
        {!inbox.threads.length ? (
          <div data-empty-state="messages" className="px-4 py-10 text-center">
            <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-[var(--primary-soft)]">
              <MessageCircle className="size-6 text-[var(--primary-ink)]" aria-hidden="true" />
            </span>
            <p className="mt-4 font-semibold">No messages yet</p>
            <p className="mx-auto mt-1 max-w-xs text-sm text-[var(--muted)]">Start a conversation with someone in the community.</p>
            <Link href={`${base}/messages/new`} scroll={false} className={`${primaryBtn} mt-5`}>
              New message
            </Link>
          </div>
        ) : !shown.length ? (
          <p className="px-4 py-8 text-center text-sm text-[var(--muted)]">{q ? "No conversations match." : filter === "unread" ? "You're all caught up." : filter === "groups" ? "No groups yet." : "Nothing here."}</p>
        ) : (
          <ul className="space-y-0.5">
            {shown.map((t) => (
              <Row key={t.id} t={t} base={base} tier={t.contact_id ? tiers[t.contact_id] : undefined} active={t.id === openId} />
            ))}
          </ul>
        )}
        {filter !== "archived" && archivedCount ? (
          <button type="button" onClick={() => setFilter("archived")} className="mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-[var(--radius-control,12px)] text-sm text-[var(--muted)] hover:bg-[var(--surface-alt)]">
            <Archive className="size-4" aria-hidden="true" /> Archived ({archivedCount})
          </button>
        ) : null}
      </div>
    </>
  );
}

function Row({ t, base, tier, active }: { t: InboxThread; base: string; tier: Badge | undefined; active: boolean }) {
  const online = t.kind === "dm" && t.active && presenceLabel(t.last_active_at).online;
  const preview = lastMessagePreview(t);
  return (
    <li data-thread-row={t.title} data-unread={t.unread || undefined}>
      <Link
        href={`${base}/messages/${t.id}`}
        scroll={false}
        aria-current={active ? "page" : undefined}
        className={`flex min-h-[4.25rem] items-center gap-3 rounded-[var(--radius-control,12px)] px-2.5 py-2 transition-colors duration-150 motion-reduce:transition-none ${active ? "bg-[var(--primary-soft)]" : "hover:bg-[var(--surface-alt)]"}`}
      >
        <ThreadFace thread={t} base={base} online={online} />
        <div className="min-w-0 flex-1">
          <p className="flex items-baseline justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={`truncate ${t.unread ? "font-bold" : "font-semibold"}`}>{t.title}</span>
              {t.kind === "dm" ? <TierBadge badge={tier} /> : null}
            </span>
            <span suppressHydrationWarning className={`shrink-0 text-[13px] ${t.unread ? "font-semibold text-[var(--primary-ink)]" : "text-[var(--muted)]"}`}>
              {listTime(t.last_at)}
            </span>
          </p>
          <p className="flex items-center gap-1.5">
            <span className={`min-w-0 flex-1 truncate text-sm ${t.unread ? "font-medium text-[var(--text)]" : "text-[var(--muted)]"} ${t.last_deleted ? "italic" : ""}`}>{preview || " "}</span>
            {t.pinned ? <Pin className="size-3.5 shrink-0 text-[var(--muted)]" aria-label="Pinned" /> : null}
            {t.muted ? <BellOff className="size-3.5 shrink-0 text-[var(--muted)]" aria-label="Muted" /> : null}
            {t.unread ? (
              <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[var(--primary)] px-1.5 text-xs leading-none font-bold text-[var(--primary-fg)]" aria-label={`${t.unread} unread`}>
                {t.unread > 99 ? "99+" : t.unread}
              </span>
            ) : null}
          </p>
        </div>
      </Link>
    </li>
  );
}
