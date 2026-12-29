"use client";

import type { PortalMemberCourse, PortalMemberGroup } from "@asr/core";
import { Search } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { IntentLink as Link } from "@/components/intent-link";
import { Badge, Button, Input, Skeleton } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Sheet } from "@/components/ui/overlay";
import { memberAccessAction } from "./actions";

export type AccessTab = "courses" | "groups";
type Access = { courses: PortalMemberCourse[]; groups: PortalMemberGroup[] };

/** With this many courses or groups the panel gets a search box. */
const SEARCH_FROM = 8;

/**
 * One member's courses (with progress) and groups, opened from a row of the Members table (docs/COURSES.md "Members
 * table"). The rows carry only a summary; the lists are read when this opens.
 */
export function MemberAccessSheet({
  subAccountId,
  member,
  first,
  showCourses,
  showGroups,
  onClose,
}: {
  subAccountId: string;
  member: { contactId: string; name: string; email: string | null; courseCount: number; groupCount: number };
  /** The list that was clicked. */
  first: AccessTab;
  showCourses: boolean;
  showGroups: boolean;
  onClose: () => void;
}) {
  const { contactId } = member;
  const [tab, setTab] = useState(first);
  const [q, setQ] = useState("");
  const [data, setData] = useState<Access | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    memberAccessAction(subAccountId, contactId)
      .then((r) => {
        if (!live) return;
        if (r.ok) setData(r.data);
        else setError(r.error);
      })
      .catch(() => live && setError("Couldn't load this. Check your connection and try again."));
    return () => {
      live = false;
    };
  }, [subAccountId, contactId, attempt]);
  const retry = useCallback(() => {
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  const words = q.trim().toLowerCase();
  const courses = data?.courses.filter((c) => c.title.toLowerCase().includes(words)) ?? [];
  const groups = data?.groups.filter((g) => g.name.toLowerCase().includes(words)) ?? [];
  const totals = { courses: data?.courses.length ?? member.courseCount, groups: data?.groups.length ?? member.groupCount };
  const found = { courses: courses.length, groups: groups.length };
  const searchable = (showCourses && totals.courses >= SEARCH_FROM) || (showGroups && totals.groups >= SEARCH_FROM);
  const tabs = [showCourses ? (["courses", "Courses"] as const) : null, showGroups ? (["groups", "Groups"] as const) : null].filter((t) => t !== null);
  const email = member.email && member.email !== member.name ? member.email : null;

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={member.name}
      description={<span className="block break-all">{email ?? "Courses and groups"}</span>}
      data-testid="member-access"
      footer={
        <Link href={`/s/${subAccountId}/learning/members/${contactId}`} className="inline-block py-1 text-sm font-medium text-brand hover:underline">
          Open lesson-by-lesson progress
        </Link>
      }
    >
      {/* The panel's own top padding counts for sticky, so the offset takes it back. */}
      <div className="sticky -top-5 z-10 -mx-6 -mt-5 space-y-3 border-b border-line bg-surface px-6 pt-5 pb-3">
        <div role="group" aria-label="What to show" className="flex gap-1 rounded-lg bg-surface-muted p-1">
          {tabs.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              onClick={() => setTab(key)}
              className={cn("flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors", tab === key ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}
            >
              {label} <span className="font-normal text-muted tabular-nums">({data && words ? `${found[key]} of ${totals[key]}` : totals[key]})</span>
            </button>
          ))}
        </div>
        {searchable ? (
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
            <Input type="search" aria-label="Find a course or group" placeholder="Find a course or group" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" />
          </div>
        ) : null}
      </div>
      {error ? (
        <div role="alert" className="space-y-3 py-8 text-center text-sm text-muted">
          <p>{error}</p>
          <Button size="sm" variant="secondary" onClick={retry}>Retry</Button>
        </div>
      ) : !data ? (
        <div role="status" className="space-y-4 pt-4">
          <span className="sr-only">Loading…</span>
          {Array.from({ length: Math.min(6, Math.max(1, totals[tab])) }, (_, i) => <Skeleton key={i} className="h-9" />)}
        </div>
      ) : found[tab] === 0 ? (
        <p className="py-8 text-center text-sm text-muted">{words ? `No ${tab} match “${q.trim()}”.` : `No ${tab} yet.`}</p>
      ) : tab === "courses" ? (
        <ul className="divide-y divide-line" data-testid="member-access-courses">
          {courses.map((c) => <CourseRow key={c.id} course={c} />)}
        </ul>
      ) : (
        <ul className="divide-y divide-line" data-testid="member-access-groups">
          {groups.map((g) => (
            <li key={g.id} className="flex items-start justify-between gap-3 py-3 text-sm">
              <span className="min-w-0 break-words text-ink">{g.name}</span>
              <span className="flex shrink-0 gap-1">
                {g.kind === "general" ? <Badge>Main community</Badge> : null}
                {g.source === "team" ? <Badge tone="brand">Team</Badge> : null}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

function CourseRow({ course: c }: { course: PortalMemberCourse }) {
  const percent = c.total ? Math.round((c.done / c.total) * 100) : null;
  return (
    <li className="space-y-1.5 py-3 text-sm">
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0 break-words text-ink">{c.title}</span>
        {c.source === "bundle" ? <Badge className="shrink-0">Bundle</Badge> : c.source === "team" ? <Badge tone="brand" className="shrink-0">Team</Badge> : null}
      </div>
      {percent == null ? (
        <p className="text-xs text-muted">No lessons yet</p>
      ) : (
        <div className="flex items-center gap-3 text-xs text-muted tabular-nums">
          <span role="progressbar" aria-label={`Progress in ${c.title}`} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-muted">
            <span className="block h-full rounded-full bg-brand" style={{ width: `${percent}%` }} />
          </span>
          <span className="w-9 text-right text-ink">{percent}%</span>
          <span className="w-24 text-right">{c.done} of {c.total} {c.total === 1 ? "lesson" : "lessons"}</span>
        </div>
      )}
    </li>
  );
}
