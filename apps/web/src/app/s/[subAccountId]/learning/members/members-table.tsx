"use client";

import type { MemberSort, PortalMember } from "@asr/core";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { RemoveMemberButton } from "@/components/remove-member-button";
import { Badge, Button, ButtonLink, Select, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { watchTime } from "@/lib/watch-time";
import { bulkMembersAction } from "./actions";
import { MemberAccessSheet, type AccessTab } from "./member-access-sheet";

/**
 * A row's person: the first course and group and how many there are, never the whole lists (someone can have 50 of each,
 * times 100 rows); the panel reads those when it opens.
 */
type Member = Omit<PortalMember, "lastActive" | "stats" | "courses" | "groups"> & {
  courses: Summary;
  groups: Summary;
  /** Has a course or group that isn't the team's own access, so there's something to remove. */
  removable: boolean;
  lastActive: string | null;
  stats: Omit<PortalMember["stats"], "joinedAt" | "lastPostAt"> & { joinedAt: string | null; lastPostAt: string | null };
};
type Summary = { first: string | null; count: number };
type Option = { id: string; label: string };
/** Where "All columns" is remembered in this browser. */
const WIDE_KEY = "asr:members-all-columns";
type BulkAction = "course" | "group" | "moderator" | "unmoderator" | "link" | "remove" | "block";

/**
 * Members & access's list (docs/COURSES.md "Courses & Community area"): tick people, then give a course, add to a
 * group, send sign-in links or remove them. The key columns show first; "All columns" adds every count (remembered in
 * this browser). Rows keep one height: courses and groups are a one-line button that opens the person's full lists
 * (MemberAccessSheet). On a phone each person is a card.
 */
export function MembersTable({
  subAccountId,
  timeZone,
  members,
  total,
  matching,
  page,
  pageSize,
  pageQuery,
  filtered,
  showCourses,
  showGroups,
  courses,
  groups,
  canRemove,
  canGive,
  canModerate,
  sort,
  dir,
  query,
}: {
  subAccountId: string;
  timeZone: string;
  members: Member[];
  total: number;
  /** How many the filters leave. */
  matching: number;
  /** The page shown (from 1), and people per page. */
  page: number;
  pageSize: number;
  /** The filters and the sort as search params, for the page links. */
  pageQuery: string;
  filtered: boolean;
  showCourses: boolean;
  showGroups: boolean;
  courses: Option[];
  groups: Option[];
  canRemove: boolean;
  canGive: boolean;
  /** Can make people moderators (docs/COMMUNITY.md "Roles and moderation"). */
  canModerate: boolean;
  sort: MemberSort;
  dir: "asc" | "desc";
  /** The page's other search params (filters), kept on the sort links. */
  query: string;
}) {
  const router = useRouter();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [action, setAction] = useState<BulkAction | "">("");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [wide, setWide] = useState(false);
  const [open, setOpen] = useState<{ member: Member; tab: AccessTab } | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const closePanel = () => {
    setOpen(null);
    // The panel has no trigger of its own, so focus goes back to the button that opened it here.
    requestAnimationFrame(() => opener.current?.focus({ preventScroll: true }));
  };
  const accessButton = (m: Member, tab: AccessTab) => (
    <AccessButton
      summary={m[tab]}
      label={`: see ${m.name}'s ${tab}`}
      onOpen={(el) => {
        opener.current = el;
        setOpen({ member: m, tab });
      }}
    />
  );
  useEffect(() => setWide(localStorage.getItem(WIDE_KEY) === "1"), []);
  // Ticks belong to the people on screen: another page, sort or filter starts with none.
  useEffect(() => setPicked(new Set()), [pageQuery, page]);
  const toggleWide = () => {
    setWide(!wide);
    localStorage.setItem(WIDE_KEY, wide ? "0" : "1");
  };
  const all = members.length > 0 && members.every((m) => picked.has(m.contactId));
  const toggle = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const pageHref = (n: number) => {
    const params = new URLSearchParams(pageQuery);
    if (n > 1) params.set("page", String(n));
    const search = params.toString();
    return `/s/${subAccountId}/learning/members${search ? `?${search}` : ""}`;
  };
  const lastPage = Math.max(1, Math.ceil(matching / pageSize));
  const options = action === "course" ? courses : action === "group" || action === "moderator" || action === "unmoderator" ? groups : [];
  const date = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone });
  const day = (d: string | null) => (d ? date.format(new Date(d)) : "—");
  const base = `/s/${subAccountId}/learning/members`;
  /** A column header that sorts the list (a link, so it works before the page's script loads). */
  const sortTh = (by: MemberSort, children: string, className?: string) => {
    const active = sort === by;
    const next = active ? (dir === "asc" ? "desc" : "asc") : by === "name" ? "asc" : "desc";
    const params = new URLSearchParams(query);
    params.set("sort", by);
    params.set("dir", next);
    return (
      <th key={by} className={cn("px-3 py-2", className)} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}>
        <Link href={`${base}?${params}`} className={cn("inline-flex items-center gap-1 whitespace-nowrap hover:text-ink", active && "text-ink")} data-sort={by}>
          {children}
          {active ? dir === "asc" ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden /> : null}
        </Link>
      </th>
    );
  };
  // A narrow table (an iPad held upright, with the menu open) leaves out "Progress", "Joined" and "Remove member" and shortens names, so the rest fits;
  // "All columns" still shows everything, and scrolls.
  const narrow = (cls: string) => (wide ? "" : cls);
  // The other columns take about 570px, so names, groups and courses share what's left in steps: everything down to
  // "Remove member" fits from a 1280px laptop up, without scrolling sideways.
  const pillWidth = "sm:@max-[80rem]:max-w-48 sm:@max-[74rem]:max-w-40 sm:@max-[70rem]:max-w-36 sm:@max-[64rem]:max-w-32";
  const num = (n: number) => (n ? n.toLocaleString("en-IN") : "—");
  const apply = async () => {
    if (!action || !picked.size) return;
    if ((action === "remove" || action === "block") && !window.confirm(`Remove ${picked.size === 1 ? "this person" : `these ${picked.size} people`} from every course and group${action === "block" ? " and block them from rejoining" : ""}? Nothing is refunded.`)) return;
    setBusy(true);
    try {
      const r = await bulkMembersAction(subAccountId, { action, contactIds: [...picked], targetId: target || undefined });
      if (!r.ok) return void toast.error(r.error);
      toast.success(r.data, { duration: 8000 });
      setPicked(new Set());
      router.refresh();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3" data-testid="portal-members">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">
          {filtered ? `${matching} of ${total}` : `${total}`} {total === 1 ? "person" : "people"}
          {matching > pageSize && members.length ? ` · showing ${(page - 1) * pageSize + 1}–${(page - 1) * pageSize + members.length}` : ""}
        </span>
        <Button size="sm" variant="ghost" aria-pressed={wide} onClick={toggleWide} className="max-sm:hidden" data-testid="members-all-columns">
          {wide ? "Fewer columns" : "All columns"}
        </Button>
        {picked.size ? (
          <div className="ml-auto flex flex-wrap items-center gap-2 rounded-lg border border-brand/30 bg-brand/5 px-2 py-1.5" data-testid="bulk-bar">
            <span className="px-1 font-medium text-ink">{picked.size} selected</span>
            <Select aria-label="Bulk action" value={action} onChange={(e) => { setAction(e.target.value as BulkAction | ""); setTarget(""); }} className="h-8 w-auto text-sm">
              <option value="">Choose an action…</option>
              {canGive && showCourses && courses.length ? <option value="course">Give a course</option> : null}
              {canGive && showGroups && groups.length ? <option value="group">Add to a group</option> : null}
              {canModerate && groups.length ? <option value="moderator">Make moderator</option> : null}
              {canModerate && groups.length ? <option value="unmoderator">Remove as moderator</option> : null}
              <option value="link">Send sign-in link</option>
              {canRemove ? <option value="remove">Remove from everything</option> : null}
              {canRemove ? <option value="block">Remove and block</option> : null}
            </Select>
            {options.length ? (
              <Select aria-label={action === "course" ? "Course to give" : action === "group" ? "Group to add them to" : "Where they moderate"} value={target} onChange={(e) => setTarget(e.target.value)} className="h-8 w-auto max-w-56 text-sm">
                <option value="">{action === "course" ? "Pick a course…" : action === "group" ? "Pick a group…" : "Moderator of…"}</option>
                {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </Select>
            ) : null}
            <Button size="sm" onClick={apply} disabled={busy || !action || (options.length > 0 && !target)} variant={action === "remove" || action === "block" ? "danger" : "primary"}>
              {busy ? "Working…" : "Apply"}
            </Button>
          </div>
        ) : null}
      </div>
      <div className="scroll-cue @container overflow-x-auto rounded-xl border border-line bg-surface shadow-xs">
        <table className={cn("w-full text-sm", table.stack, wide ? "sm:min-w-[1500px]" : "sm:@max-[64rem]:[&_:is(td,th)]:px-2")}>
          <thead className="border-b border-line bg-surface-muted/50 text-left text-xs font-medium text-muted">
            <tr>
              <th className="w-10 px-3 py-2">
                <input type="checkbox" aria-label="Select everyone shown" checked={all} onChange={() => setPicked(all ? new Set() : new Set(members.map((m) => m.contactId)))} className="accent-brand" />
              </th>
              {sortTh("name", "Person")}
              {showGroups ? <th className="px-3 py-2">Groups</th> : null}
              {showCourses ? <th className="px-3 py-2">Courses</th> : null}
              {showCourses ? sortTh("progress", "Progress", narrow("sm:@max-[56rem]:hidden")) : null}
              {wide && showCourses ? <th className="px-3 py-2 text-right whitespace-nowrap">Courses done</th> : null}
              {wide && showCourses ? <th className="px-3 py-2 text-right">Modules</th> : null}
              {wide && showCourses ? sortTh("lessons", "Lessons", "text-right") : null}
              {wide && showCourses ? sortTh("watch", "Watch time", "text-right") : null}
              {sortTh("lastActive", "Last active")}
              {wide ? sortTh("activeDays", "Active days", "text-right") : null}
              {wide && showGroups ? sortTh("posts", "Posts", "text-right") : null}
              {wide && showGroups ? <th className="px-3 py-2 text-right">Comments</th> : null}
              {wide && showGroups ? <th className="px-3 py-2 text-right">Likes</th> : null}
              {wide && showGroups ? sortTh("level", "Level", "text-right") : null}
              {sortTh("joined", "Joined", narrow("sm:@max-[56rem]:hidden"))}
              {wide && showGroups ? <th className="px-3 py-2 whitespace-nowrap">Last post</th> : null}
              <th className="px-3 py-2">Role</th>
              {canRemove ? <th className={cn("px-3 py-2", narrow("sm:@max-[56rem]:hidden"))}><span className="sr-only">Actions</span></th> : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {members.length === 0 ? (
              <tr><td colSpan={20} className="px-3 py-6 text-center text-muted">Nobody matches these filters.</td></tr>
            ) : null}
            {members.map((m) => (
              <tr key={m.contactId} className={cn("sm:h-14", picked.has(m.contactId) && "bg-brand/5")} data-member={m.email ?? m.name}>
                <td className="px-3 py-2 align-top" data-pick="">
                  <input type="checkbox" aria-label={`Select ${m.name}`} checked={picked.has(m.contactId)} onChange={() => toggle(m.contactId)} className="accent-brand" />
                </td>
                <td className={cn("max-w-56 px-3 py-2 align-top", narrow("sm:@max-[70rem]:max-w-40 sm:@max-[64rem]:max-w-38 sm:@max-[56rem]:max-w-40"))} data-main="">
                  <Link href={`/s/${subAccountId}/learning/members/${m.contactId}`} className="block truncate font-medium text-ink hover:text-brand hover:underline">{m.name}</Link>
                  {m.email && m.email !== m.name ? <p className="truncate text-xs text-muted">{m.email}</p> : null}
                </td>
                {showGroups ? (
                  <td className={cn("max-w-56 px-3 py-2 align-top text-xs text-muted max-sm:flex! max-sm:max-w-full! max-sm:items-center sm:min-w-28", narrow(`${pillWidth} sm:@max-[56rem]:max-w-40`))} data-label="Groups">
                    {accessButton(m, "groups")}
                  </td>
                ) : null}
                {showCourses ? (
                  <td className={cn("max-w-64 px-3 py-2 align-top text-xs text-muted max-sm:flex! max-sm:max-w-full! max-sm:items-center", narrow(`${pillWidth} sm:@max-[56rem]:max-w-36`))} data-label="Courses">
                    {accessButton(m, "courses")}
                  </td>
                ) : null}
                {showCourses ? (
                  <td className={cn("px-3 py-2 align-top tabular-nums", narrow("sm:@max-[56rem]:hidden"))} data-label="Progress">
                    {m.progress == null ? <span className="text-muted">—</span> : (
                      <div className="flex items-center gap-2 max-sm:inline-flex">
                        <span className="h-1.5 w-14 overflow-hidden rounded-full bg-surface-muted"><span className="block h-full rounded-full bg-brand" style={{ width: `${Math.round(m.progress * 100)}%` }} /></span>
                        <span className="text-xs text-muted">{Math.round(m.progress * 100)}%</span>
                      </div>
                    )}
                  </td>
                ) : null}
                {wide && showCourses ? (
                  <>
                    <td className="px-3 py-2 text-right align-top tabular-nums" data-col="courses-done">{num(m.stats.coursesCompleted)}</td>
                    <td className="px-3 py-2 text-right align-top tabular-nums" data-col="modules">{num(m.stats.modulesCompleted)}</td>
                    <td className="px-3 py-2 text-right align-top tabular-nums" data-col="lessons">{num(m.stats.lessonsCompleted)}</td>
                    <td className="px-3 py-2 text-right align-top tabular-nums whitespace-nowrap" data-col="watch">{watchTime(m.stats.watchSeconds)}</td>
                  </>
                ) : null}
                <td className="px-3 py-2 align-top text-xs whitespace-nowrap text-muted" data-label="Last active">{m.lastActive ? date.format(new Date(m.lastActive)) : "Not yet"}</td>
                {wide ? <td className="px-3 py-2 text-right align-top tabular-nums" data-col="active-days">{num(m.stats.activeDays)}</td> : null}
                {wide && showGroups ? (
                  <>
                    <td className="px-3 py-2 text-right align-top tabular-nums" data-col="posts">{num(m.stats.posts)}</td>
                    <td className="px-3 py-2 text-right align-top tabular-nums" data-col="comments">{num(m.stats.comments)}</td>
                    <td className="px-3 py-2 text-right align-top tabular-nums" data-col="likes">{num(m.stats.likesReceived)}</td>
                    <td className="px-3 py-2 text-right align-top tabular-nums" data-col="level">{m.stats.level}</td>
                  </>
                ) : null}
                <td className={cn("px-3 py-2 align-top text-xs whitespace-nowrap text-muted", narrow("sm:@max-[56rem]:hidden"))} data-label="Joined">{day(m.stats.joinedAt)}</td>
                {wide && showGroups ? <td className="px-3 py-2 align-top text-xs whitespace-nowrap text-muted">{day(m.stats.lastPostAt)}</td> : null}
                <td className="px-3 py-2 align-top" data-label="Role">
                  <div className="inline-flex flex-wrap gap-1">
                    {m.blocked ? <Badge tone="danger">Blocked</Badge> : m.team ? <Badge tone="brand">Team</Badge> : <Badge>Member</Badge>}
                    {m.roles.length ? (
                      <span title={m.roles.map((r) => `${r.role === "admin" ? "Admin" : "Moderator"} of ${r.name}`).join(", ")}>
                        <Badge tone="brand" className="whitespace-nowrap">{m.roles.some((r) => r.role === "admin") ? "Admin" : "Moderator"}{m.roles.length > 1 ? ` · ${m.roles.length}` : ""}</Badge>
                      </span>
                    ) : null}
                  </div>
                </td>
                {canRemove ? (
                  <td className={cn("px-3 py-2 text-right align-top", narrow("sm:@max-[56rem]:hidden"))} data-actions="">
                    {!m.blocked && m.removable ? (
                      <RemoveMemberButton subAccountId={subAccountId} contactId={m.contactId} name={m.name} back={`/s/${subAccountId}/learning/members`} />
                    ) : null}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {lastPage > 1 ? (
        <nav aria-label="Pages of people" className="flex items-center justify-between gap-2 text-sm text-muted" data-testid="members-pages">
          <span>Page {page} of {lastPage}</span>
          <div className="flex gap-2">
            <ButtonLink href={pageHref(page - 1)} variant="secondary" size="sm" aria-disabled={page <= 1} className={page <= 1 ? "pointer-events-none opacity-50" : ""}>
              <ChevronLeft /> Previous
            </ButtonLink>
            <ButtonLink href={pageHref(page + 1)} variant="secondary" size="sm" aria-disabled={page >= lastPage} className={page >= lastPage ? "pointer-events-none opacity-50" : ""}>
              Next <ChevronRight />
            </ButtonLink>
          </div>
        </nav>
      ) : null}
      {open ? (
        <MemberAccessSheet
          key={open.member.contactId}
          subAccountId={subAccountId}
          member={{ ...open.member, courseCount: open.member.courses.count, groupCount: open.member.groups.count }}
          first={open.tab}
          showCourses={showCourses}
          showGroups={showGroups}
          onClose={closePanel}
        />
      ) : null}
    </div>
  );
}

/** One line: the first course or group and "+41 more", opening them all. */
function AccessButton({ summary, label, onOpen }: { summary: Summary; label: string; onOpen: (el: HTMLButtonElement) => void }) {
  if (!summary.count) return <span>—</span>;
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      onClick={(e) => onOpen(e.currentTarget)}
      className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-1 text-left text-xs text-ink transition-colors hover:border-line-strong hover:bg-surface-muted"
    >
      <span className="min-w-0 truncate">{summary.first}</span>
      {summary.count > 1 ? <span className="shrink-0 font-medium whitespace-nowrap text-brand">+{summary.count - 1} more</span> : null}
      <span className="sr-only">{label}</span>
    </button>
  );
}
