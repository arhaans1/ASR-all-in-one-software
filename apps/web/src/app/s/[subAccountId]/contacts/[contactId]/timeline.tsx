"use client";

import type { ActivityItem, ActivityKind } from "@asr/core";
import { CalendarDays, CircleDollarSign, ClipboardList, FileText, KanbanSquare, ListChecks, Loader2, MessageCircle, Phone, Pin, PinOff, Search, StickyNote, Trash2, Workflow, X } from "lucide-react";
import { useEffect, useMemo, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { IntentLink as Link } from "@/components/intent-link";
import { cn } from "@/components/ui/cn";
import { ymdInZone } from "@asr/core/availability";
import { zoneTime } from "@/lib/zone-time";
import { deleteCallAction, pinNoteAction } from "./call-actions";
import { loadActivityAction } from "./record-actions";
import { TIMELINE_FILTERS, type TimelineFilter } from "./timeline-filters";

const ICONS: Record<ActivityKind, typeof Phone> = {
  message: MessageCircle,
  call: Phone,
  note: StickyNote,
  task: ListChecks,
  appointment: CalendarDays,
  deal: KanbanSquare,
  payment: CircleDollarSign,
  form: FileText,
  automation: Workflow,
};
const CHANNEL: Record<string, string> = { email: "email", whatsapp: "WhatsApp", whatsapp_qr: "WhatsApp", chat: "website chat", facebook: "Messenger", instagram: "Instagram" };
const EMPTY: Partial<Record<TimelineFilter, string>> = {
  all: "Nothing here yet. Notes, messages, calls, bookings and payments show up as they happen.",
  note: "No notes yet.",
  message: "No messages yet.",
  call: "No calls logged yet.",
  task: "No tasks yet.",
  meeting: "No meetings yet.",
  form: "No form submissions yet.",
  payment: "No payments yet.",
  system: "No deal or automation activity yet.",
};

export type PinnedNote = { id: string; body: string; author: string; at: Date };

/**
 * The contact's timeline (docs/CONTACTS.md "Activity"): pinned notes on top, then everything newest first, grouped by
 * day. The chips filter it (`?activity=`, counts from the server); "Load older activity" pages back. "Changes" (admins)
 * shows the audit log instead.
 */
export function Timeline({
  subAccountId,
  contactId,
  contactName,
  tz,
  userId,
  isAdmin,
  initialFilter,
  initialItems,
  initialMore,
  counts,
  pinned,
  changes,
}: {
  subAccountId: string;
  contactId: string;
  /** Their first name (or name), for "Rohan replied on WhatsApp". */
  contactName: string;
  tz: string;
  userId: string;
  isAdmin: boolean;
  initialFilter: TimelineFilter;
  initialItems: ActivityItem[];
  initialMore: boolean;
  counts: Record<TimelineFilter, number>;
  pinned: PinnedNote[];
  /** The audit log, rendered on the server; null when the person can't see it. */
  changes: ReactNode | null;
}) {
  const [filter, setFilter] = useState<TimelineFilter>(initialFilter);
  const [items, setItems] = useState(initialItems);
  const [more, setMore] = useState(initialMore);
  const [loading, start] = useTransition();
  const [search, setSearch] = useState<string | null>(null);
  // A save elsewhere on the page re-renders it on the server: take the new first page.
  useEffect(() => {
    setFilter(initialFilter);
    setItems(initialItems);
    setMore(initialMore);
  }, [initialFilter, initialItems, initialMore]);

  const load = (next: TimelineFilter, before: Date | null) =>
    start(async () => {
      const res = await loadActivityAction(subAccountId, contactId, next, before ? before.toISOString() : null);
      if (!res.ok) return void toast.error(res.error);
      setItems((prev) => {
        if (!before) return res.data.items;
        const seen = new Set(prev.map((i) => i.id));
        return [...prev, ...res.data.items.filter((i) => !seen.has(i.id))];
      });
      setMore(res.data.more);
    });

  const choose = (next: TimelineFilter) => {
    setFilter(next);
    const url = new URL(window.location.href);
    if (next === "all") url.searchParams.delete("activity");
    else url.searchParams.set("activity", next);
    window.history.replaceState(window.history.state, "", url);
    if (next !== "changes") load(next, null);
  };

  const q = (search ?? "").trim().toLowerCase();
  const shown = useMemo(
    () =>
      items.filter((i) => !(i.kind === "note" && i.pinned)).filter((i) => !q || `${i.title} ${i.detail ?? ""} ${i.body ?? ""} ${i.by ?? ""}`.toLowerCase().includes(q)),
    [items, q],
  );
  const days = useMemo(() => groupByDay(shown, tz), [shown, tz]);
  const showPinned = (filter === "all" || filter === "note") && pinned.length > 0 && !q;
  const chips = TIMELINE_FILTERS.filter((f) => f.key !== "changes" || changes !== null);

  return (
    <div className="space-y-3" data-activity="">
      <div id="activity" className="scroll-mt-28" />
      <div className="flex items-start gap-2">
        <nav aria-label="Show activity" className="flex min-w-0 flex-1 flex-wrap gap-1.5">
          {chips.map((f) => {
            const active = filter === f.key;
            return (
              <a
                key={f.key}
                href={f.key === "all" ? "?" : `?activity=${f.key}`}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                  e.preventDefault();
                  choose(f.key);
                }}
                aria-current={active ? "true" : undefined}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors",
                  active ? "border-action bg-action text-on-action" : "border-line bg-surface text-ink hover:border-line-strong",
                )}
              >
                {f.label}
                {f.key !== "changes" ? <span className={cn("tabular-nums", active ? "opacity-70" : "text-subtle")}>{counts[f.key] ?? 0}</span> : null}
              </a>
            );
          })}
        </nav>
        {filter !== "changes" ? (
          search === null ? (
            <button type="button" onClick={() => setSearch("")} aria-label="Search activity" className="grid size-8 shrink-0 place-items-center rounded-full border border-line bg-surface text-muted hover:text-ink">
              <Search className="size-4" />
            </button>
          ) : null
        ) : null}
      </div>
      {search !== null && filter !== "changes" ? (
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <input
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setSearch(null)}
            placeholder="Search what's loaded…"
            aria-label="Search activity"
            className="h-9 w-full rounded-lg border border-line bg-surface pr-9 pl-9 text-sm text-ink outline-none placeholder:text-subtle focus:border-brand focus:ring-3 focus:ring-brand/15"
          />
          <button type="button" onClick={() => setSearch(null)} aria-label="Close search" className="absolute top-1/2 right-2 grid size-6 -translate-y-1/2 place-items-center rounded text-muted hover:text-ink">
            <X className="size-4" />
          </button>
        </div>
      ) : null}

      {showPinned ? (
        <ul className="space-y-2" aria-label="Pinned notes">
          {pinned.map((n) => (
            <li key={n.id} data-note="pinned" className="relative rounded-xl border border-warning/30 bg-warning/10 px-4 py-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-warning">
                  <Pin className="size-3.5" aria-hidden /> Pinned
                </span>
                <span className="flex items-center gap-1 text-muted">
                  {n.author} · {zoneTime(n.at, tz, { day: "numeric", month: "short" })}
                  <PinButton subAccountId={subAccountId} contactId={contactId} noteId={n.id} pinned />
                </span>
              </div>
              <p className="mt-1.5 text-sm whitespace-pre-wrap text-ink">{n.body}</p>
            </li>
          ))}
        </ul>
      ) : null}

      <div className={cn("rounded-xl border border-line bg-surface shadow-xs transition-opacity", loading && "opacity-60")} aria-busy={loading}>
        {filter === "changes" ? (
          <div className="p-4 sm:p-5">{changes}</div>
        ) : days.length === 0 ? (
          <p className="flex items-center gap-2 px-5 py-8 text-sm text-muted">
            <ClipboardList className="size-4 shrink-0" /> {q ? "Nothing loaded matches your search." : (EMPTY[filter] ?? EMPTY.all)}
          </p>
        ) : (
          <div className="px-4 pt-1 pb-4 sm:px-5">
            {days.map((d) => (
              <section key={d.key}>
                <h3 className="pt-4 pb-1 text-[11px] font-semibold tracking-wider text-muted uppercase">{d.label}</h3>
                <ol className="divide-y divide-line">
                  {d.items.map((it) => (
                    <Item key={it.id} it={it} subAccountId={subAccountId} contactId={contactId} contactName={contactName} tz={tz} canDelete={it.kind === "call" && (isAdmin || it.loggedBy === userId)} />
                  ))}
                </ol>
              </section>
            ))}
            {more ? (
              <div className="flex justify-center border-t border-line pt-4">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => load(filter, items.at(-1)?.at ?? null)}
                  className="inline-flex h-9 items-center gap-2 rounded-lg border border-control-border bg-surface px-4 text-sm font-medium text-ink shadow-xs hover:bg-surface-muted disabled:opacity-60"
                >
                  {loading ? <Loader2 className="size-4 animate-spin" /> : null} Load older activity
                </button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

function groupByDay(items: ActivityItem[], tz: string) {
  const today = ymdInZone(new Date(), tz);
  const yesterday = ymdInZone(new Date(Date.now() - 86_400_000), tz);
  const year = today.slice(0, 4);
  const out: { key: string; label: string; items: ActivityItem[] }[] = [];
  for (const it of items) {
    const key = ymdInZone(it.at, tz);
    let group = out.at(-1);
    if (group?.key !== key) {
      const date = zoneTime(it.at, tz, key.startsWith(year) ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
      const label = key === today ? `Today · ${date}` : key === yesterday ? `Yesterday · ${date}` : zoneTime(it.at, tz, { weekday: "short" }) + ` · ${date}`;
      group = { key, label, items: [] };
      out.push(group);
    }
    group.items.push(it);
  }
  return out;
}

/** "Deal moved: Braces · New lead → Qualified" → bold "Deal moved", then the rest (the text stays whole for search). */
function Headline({ title }: { title: string }) {
  const i = title.indexOf(": ");
  if (i < 0) return <span className="font-medium text-ink">{title}</span>;
  return (
    <>
      <span className="font-medium text-ink">{title.slice(0, i)}</span>
      <span className="text-muted">: {title.slice(i + 2)}</span>
    </>
  );
}

function Item({ it, subAccountId, contactId, contactName, tz, canDelete }: { it: ActivityItem; subAccountId: string; contactId: string; contactName: string; tz: string; canDelete: boolean }) {
  const Icon = ICONS[it.kind];
  const time = zoneTime(it.at, tz, { hour: "numeric", minute: "2-digit" });
  const href = it.href ? `/s/${subAccountId}${it.href}` : null;
  let head: ReactNode;
  let body: ReactNode = it.detail ? <p className="mt-1 line-clamp-3 text-sm break-words text-muted">{it.detail}</p> : null;
  if (it.kind === "message" && it.direction !== "note") {
    const ch = CHANNEL[it.channel ?? ""] ?? it.channel ?? "message";
    const subject = it.title.includes(": ") ? it.title.slice(it.title.indexOf(": ") + 2) : null;
    const status = /scheduled|failed/.exec(it.title)?.[0];
    head =
      it.direction === "inbound" ? (
        <>
          <span className="font-medium text-ink">{contactName}</span> <span className="text-muted">{it.channel === "email" ? "sent an email" : `replied on ${ch}`}</span>
        </>
      ) : (
        <>
          <span className="font-medium text-ink">{it.by ?? "Automation"}</span>{" "}
          <span className="text-muted">
            {status === "scheduled" ? "scheduled" : status === "failed" ? "couldn't send" : "sent"} {it.channel === "email" ? "an email" : `a ${ch} message`}
          </span>
        </>
      );
    if (subject) head = <>{head}<span className="text-muted"> · {subject}</span></>;
    body = it.detail ? (
      <p className={cn("mt-1.5 rounded-xl px-3 py-2 text-sm break-words whitespace-pre-line", it.direction === "inbound" ? "bg-surface-muted text-ink" : "bg-brand-soft text-ink")}>{it.detail}</p>
    ) : null;
  } else if (it.kind === "note") {
    head = (
      <>
        <span className="font-medium text-ink">{it.by ?? "Someone"}</span> <span className="text-muted">added a note</span>
      </>
    );
    body = <p className="mt-1 text-sm break-words whitespace-pre-wrap text-ink">{it.body ?? it.detail}</p>;
  } else if (it.kind === "call") {
    head = (
      <>
        <Headline title={it.title} />
        {it.by ? <span className="text-muted"> · logged by {it.by}</span> : null}
      </>
    );
  } else {
    head = <Headline title={it.title} />;
  }
  return (
    <li className="flex gap-3 py-3" data-activity-item={it.kind} data-note={it.kind === "note" ? "" : undefined} data-call={it.kind === "call" ? "" : undefined}>
      <span
        className={cn(
          "mt-0.5 grid size-8 shrink-0 place-items-center rounded-full border",
          it.kind === "payment" ? "border-success/25 bg-success/10 text-success" : "border-line bg-surface-muted text-muted",
        )}
      >
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3">
          <p className="min-w-0 text-sm break-words">{href ? <Link href={href} className="hover:underline">{head}</Link> : head}</p>
          <span className="flex shrink-0 items-center gap-1 pt-px text-xs text-muted tabular-nums">
            {time}
            {it.kind === "note" ? <PinButton subAccountId={subAccountId} contactId={contactId} noteId={it.id} pinned={false} /> : null}
            {canDelete ? (
              <ConfirmDialog
                trigger={
                  <>
                    <Trash2 className="size-3.5" aria-hidden />
                    <span className="sr-only">Delete the call from {zoneTime(it.at, tz)}</span>
                  </>
                }
                triggerSize="icon"
                triggerClassName="size-6"
                title="Delete this call?"
                description="It goes from the contact's activity. This can't be undone."
                action={deleteCallAction.bind(null, subAccountId, contactId, it.id)}
                confirmLabel="Delete call"
                successMessage="Call deleted."
              />
            ) : null}
          </span>
        </div>
        {it.startsAt ? <p className="mt-0.5 text-xs text-muted">For {zoneTime(it.startsAt, tz)}</p> : null}
        {body}
      </div>
    </li>
  );
}

function PinButton({ subAccountId, contactId, noteId, pinned }: { subAccountId: string; contactId: string; noteId: string; pinned: boolean }) {
  const [busy, start] = useTransition();
  return (
    <button
      type="button"
      disabled={busy}
      aria-label={pinned ? "Unpin this note" : "Pin this note"}
      title={pinned ? "Unpin" : "Pin to the top"}
      onClick={() =>
        start(async () => {
          const res = await pinNoteAction(subAccountId, contactId, noteId, !pinned, undefined);
          if (res?.error) toast.error(res.error);
        })
      }
      className="grid size-6 place-items-center rounded-md text-muted hover:bg-surface-muted hover:text-ink disabled:opacity-50"
    >
      {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
    </button>
  );
}
