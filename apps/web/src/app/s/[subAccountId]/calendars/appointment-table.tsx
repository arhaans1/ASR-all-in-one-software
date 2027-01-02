"use client";

import type { AppointmentSearchRow } from "@asr/core";
import { APPOINTMENT_STATUS_LABELS, LIST_PAGE_SIZE, LIST_RANGE_OPTIONS, withParams, type ListParams, type ListSort } from "@asr/core/appointment-view";
import { ArrowDown, ArrowUp, Download, ExternalLink, Search } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { DateRangePicker } from "@/components/date-range-picker";
import { Button, ButtonLink, buttonClass, cn, Input, Select, table } from "@/components/ui";
import { AppointmentSheet, StatusBadge } from "./appointment-sheet";

/** The list's filters as address parameters (page left out). */
export function listQuery(p: ListParams): Record<string, string> {
  return {
    tab: "list",
    range: p.range,
    from: p.range === "custom" ? p.from : "",
    to: p.range === "custom" ? p.to : "",
    cal: p.calendarIds.join(","),
    user: p.user,
    status: p.statuses.join(","),
    q: p.q,
    sort: p.sort,
    dir: p.dir,
  };
}

/** Columns left out on phones (the details panel shows them). */
const PHONE_HIDDEN = "hidden sm:table-cell";
/** "Created": also left out of a narrow table (an iPad held upright, with the menu open), so names keep their room. */
const WIDE_ONLY = "hidden sm:table-cell sm:@max-[54rem]:hidden";

export function AppointmentTable({
  subAccountId,
  tz,
  viewerId,
  rows,
  total,
  params,
  calendars,
  users,
}: {
  subAccountId: string;
  tz: string;
  viewerId: string;
  rows: AppointmentSearchRow[];
  total: number;
  params: ListParams;
  calendars: { id: string; name: string }[];
  users: { userId: string; name: string }[];
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState({ q: params.q });
  const base = `/s/${subAccountId}/calendars`;
  const query = listQuery(params);
  const go = (over: Record<string, string>) => router.push(withParams(base, { ...query, ...over }));
  const pages = Math.max(1, Math.ceil(total / LIST_PAGE_SIZE));

  const date = new Intl.DateTimeFormat("en-IN", { timeZone: tz, weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const time = new Intl.DateTimeFormat("en-IN", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  const created = new Intl.DateTimeFormat("en-IN", { timeZone: tz, day: "numeric", month: "short", year: "numeric" });

  const sortHead = (key: ListSort, label: string, className?: string) => {
    const active = params.sort === key;
    const nextDir = active ? (params.dir === "asc" ? "desc" : "asc") : key === "contact" || key === "calendar" ? "asc" : "desc";
    return (
      <th className={cn(table.th, className)} aria-sort={active ? (params.dir === "asc" ? "ascending" : "descending") : undefined}>
        <Link href={withParams(base, { ...query, sort: key, dir: nextDir })} className="inline-flex items-center gap-1 hover:text-ink">
          {label}
          {active ? params.dir === "asc" ? <ArrowUp className="size-3" /> : <ArrowDown className="size-3" /> : null}
        </Link>
      </th>
    );
  };

  return (
    <div className="space-y-3">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          go({ q: draft.q.trim() });
        }}
      >
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted" />
          <Input aria-label="Search by contact" placeholder="Search contact name, email or phone" value={draft.q} onChange={(e) => setDraft({ q: e.target.value })} className="h-9 w-72 pl-8" />
        </div>
        <DateRangePicker
          options={LIST_RANGE_OPTIONS}
          value={{ range: params.range, from: params.from || undefined, to: params.to || undefined }}
          align="start"
          onChange={(v) => go({ range: v.range ?? "all", dir: "", from: v.from ?? "", to: v.to ?? "", q: draft.q.trim() })}
        />
        <Select aria-label="Calendar" value={params.calendarIds.length === 1 ? params.calendarIds[0] : params.calendarIds.length ? "__many" : ""} onChange={(e) => go({ cal: e.target.value })} className="h-9 w-auto">
          <option value="">All calendars</option>
          {params.calendarIds.length > 1 ? <option value="__many" disabled>{params.calendarIds.length} calendars</option> : null}
          {calendars.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
        <Select aria-label="Assigned to" value={params.user} onChange={(e) => go({ user: e.target.value })} className="h-9 w-auto">
          <option value="">Anyone assigned</option>
          {users.map((u) => (
            <option key={u.userId} value={u.userId}>
              {u.name}
            </option>
          ))}
          <option value="none">No one assigned</option>
        </Select>
        <Select aria-label="Status" value={params.statuses.length === 1 ? params.statuses[0] : ""} onChange={(e) => go({ status: e.target.value })} className="h-9 w-auto">
          <option value="">Any status</option>
          {Object.entries(APPOINTMENT_STATUS_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <Button type="submit" variant="secondary">
          Apply
        </Button>
        <a href={withParams(`${base}/export`, query)} className={buttonClass("secondary", "md", "ml-auto gap-1.5")}>
          <Download className="size-4" /> Export CSV
        </a>
      </form>

      <div className={cn(table.wrap, "scroll-cue @container")}>
        <table className={table.table}>
          <thead className={table.head}>
            <tr>
              {sortHead("start", "Date & time")}
              {sortHead("contact", "Contact")}
              {/* On a phone: date, contact and status; the rest from wider screens (all in the details panel). */}
              {sortHead("calendar", "Calendar", PHONE_HIDDEN)}
              <th className={cn(table.th, PHONE_HIDDEN)}>Assigned to</th>
              <th className={cn(table.th, PHONE_HIDDEN)}>Meeting</th>
              {sortHead("status", "Status")}
              {sortHead("created", "Created", WIDE_ONLY)}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-sm text-muted">
                  No appointments match.
                </td>
              </tr>
            ) : (
              rows.map((a) => (
                <tr key={a.id} className={cn(table.row, "cursor-pointer")} onClick={() => setSelected(a.id)}>
                  <td className={cn(table.td, "whitespace-nowrap")}>
                    <span className="block font-medium text-ink">{date.format(a.startsAt)}</span>
                    <span className="text-xs text-muted tabular-nums">
                      {time.format(a.startsAt)} – {time.format(a.endsAt)}
                    </span>
                  </td>
                  <td className={cn(table.td, "wrap-anywhere max-sm:w-full max-sm:max-w-0 sm:max-w-72 sm:min-w-44 sm:@max-[54rem]:max-w-44")}>
                    {a.contactId ? (
                      <Link href={`/s/${subAccountId}/contacts/${a.contactId}`} onClick={(e) => e.stopPropagation()} className="font-medium text-ink hover:underline">
                        {a.contactName ?? a.contactEmail ?? a.contactPhone ?? "Contact"}
                      </Link>
                    ) : (
                      <span className="text-muted">No contact</span>
                    )}
                    {a.contactName && (a.contactEmail || a.contactPhone) ? <span className="block truncate text-xs text-muted" title={a.contactEmail ?? a.contactPhone ?? undefined}>{a.contactEmail ?? a.contactPhone}</span> : null}
                  </td>
                  <td className={cn(table.td, PHONE_HIDDEN)}>{a.calendarName}</td>
                  <td className={cn(table.td, PHONE_HIDDEN)}>{a.assignedName ?? (a.assignedUserId ? "Team member" : null) ?? <span className="text-muted">—</span>}</td>
                  <td className={cn(table.td, PHONE_HIDDEN)}>
                    {a.meetingUrl ? (
                      <a href={a.meetingUrl} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="inline-flex items-center gap-1 text-brand hover:underline">
                        Join <ExternalLink className="size-3.5" />
                      </a>
                    ) : (
                      <span className="text-muted">—</span>
                    )}
                  </td>
                  <td className={table.td}>
                    <StatusBadge status={a.status} />
                  </td>
                  <td className={cn(table.td, WIDE_ONLY, "whitespace-nowrap text-muted")}>{created.format(a.createdAt)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted">
        <span>
          {[total ? `${(params.page - 1) * LIST_PAGE_SIZE + 1}–${Math.min(params.page * LIST_PAGE_SIZE, total)} of ${total.toLocaleString("en-IN")}` : params.page > 1 ? "This page is past the end." : "", `Times in ${tz}`].filter(Boolean).join(" · ")}
        </span>
        <div className="flex items-center gap-1">
          {params.page > 1 ? (
            <ButtonLink href={withParams(base, { ...query, page: Math.min(params.page - 1, pages) })} variant="secondary" size="sm">
              Previous
            </ButtonLink>
          ) : null}
          {params.page < pages ? (
            <ButtonLink href={withParams(base, { ...query, page: params.page + 1 })} variant="secondary" size="sm">
              Next
            </ButtonLink>
          ) : null}
        </div>
      </div>
      <AppointmentSheet appt={rows.find((r) => r.id === selected) ?? null} subAccountId={subAccountId} tz={tz} viewerId={viewerId} onClose={() => setSelected(null)} />
    </div>
  );
}
