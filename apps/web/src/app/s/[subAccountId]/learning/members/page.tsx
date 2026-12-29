import { canRemoveMembers, dateRangeValue, dayBounds, FILTER_DATE_OPTIONS, listBlockedMembers, listCommunities, listCourses, listPortalMembers, oneByOne, pickedDates, PORTAL_MEMBERS_PAGE, portalMemberFilters, resolveDateFilter, type PortalMemberFilters } from "@asr/core";
import { Download, Users } from "lucide-react";
import { redirect } from "next/navigation";
import { BlockedMembersCard } from "@/components/blocked-members-card";
import { DateRangeInput } from "@/components/date-range-picker";
import { FormDialog } from "@/components/form-dialog";
import { Button, buttonClass, EmptyState, Input, Label, Select, Textarea } from "@/components/ui";
import { asPortalUser } from "@/lib/learning-portal";
import { startLoading } from "@/lib/session";
import { requireLearning } from "../access";
import { addPeopleAction } from "./actions";
import { MembersTable } from "./members-table";

export const metadata = { title: "Members & access · Courses & Community" };

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;

/** Members & access (docs/COURSES.md "Courses & Community area"): everyone in the portal, with filters and bulk actions. */
export default async function MembersPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<Search> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireLearning(subAccountId);
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const joined = resolveDateFilter({ range: one(sp.range), from: one(sp.from), to: one(sp.to) }, { tz });
  const filters: PortalMemberFilters = portalMemberFilters.parse({
    joined: joined.preset === "all" ? undefined : dayBounds(joined, tz),
    q: one(sp.q),
    group: one(sp.group),
    course: one(sp.course),
    role: one(sp.role),
    notStarted: one(sp.status) === "not-started" || undefined,
    inactive: one(sp.status) === "inactive" || undefined,
    sort: one(sp.sort),
    dir: one(sp.dir),
  });
  // The filters as search params, for the sort links and the export.
  const query = new URLSearchParams(
    Object.entries({ q: filters.q, group: filters.group, course: filters.course, role: filters.role, status: one(sp.status), ...dateRangeValue(joined) }).filter((e): e is [string, string] => !!e[1]),
  ).toString();
  const exportParams = new URLSearchParams(query);
  if (filters.sort) exportParams.set("sort", filters.sort);
  if (filters.dir) exportParams.set("dir", filters.dir);
  // The page's own links keep the sort; sorting or filtering again starts from the first page.
  const pageNum = Math.min(10_000, Math.max(1, Number.parseInt(one(sp.page) ?? "1", 10) || 1));
  const exportQuery = exportParams.toString();
  // The community being worked on (docs/MULTI-PORTAL.md "In the CRM"): its members, courses and groups.
  const load = startLoading(
    asPortalUser(ctx.portal.id, (tx) =>
      oneByOne(
        () => listPortalMembers(tx, subAccountId, filters, new Date(), PORTAL_MEMBERS_PAGE, (pageNum - 1) * PORTAL_MEMBERS_PAGE),
        () => listCourses(tx, subAccountId).catch(() => []),
        () => listCommunities(tx, subAccountId).catch(() => []),
        () => canRemoveMembers(tx, subAccountId),
        () => listBlockedMembers(tx, subAccountId).catch(() => []),
      ),
    ),
  );
  const [list, courses, groups, canRemove, blocked] = await load();
  const base = `/s/${subAccountId}/learning/members`;
  // A page past the end (people were removed, or an old link) opens the last one.
  if (!list.members.length && list.matching && pageNum > 1) {
    const last = new URLSearchParams(exportQuery);
    last.set("page", String(Math.ceil(list.matching / PORTAL_MEMBERS_PAGE)));
    redirect(`${base}?${last}`);
  }
  const filtered = !!(filters.q || filters.group || filters.course || filters.role || filters.notStarted || filters.inactive || filters.joined);
  const courseOptions = ctx.courses ? courses.map((c) => ({ id: c.id, label: c.status === "published" ? c.title : `${c.title} (draft)` })) : [];
  const groupOptions = ctx.community ? groups.map((g) => ({ id: g.id, label: g.kind === "general" ? `${g.name} (${ctx.portal.first ? "main community" : "everyone with access"})` : g.status === "published" ? g.name : `${g.name} (draft)` })) : [];
  const canAdd = ctx.manager || ctx.permissions.includes("courses.edit") || ctx.permissions.includes("community.moderate");

  const add = canAdd && (courseOptions.length || groupOptions.length) ? (
    <FormDialog
      trigger="Add people"
      title="Add people"
      description="Type or paste email addresses, one per line (a name before or after each is fine), or pick a CSV file with an email column. They get the course and / or group you choose."
      action={addPeopleAction.bind(null, subAccountId)}
      submitLabel="Add"
    >
      <div className="space-y-3">
        <div>
          <Label htmlFor="emails">Email addresses</Label>
          <Textarea id="emails" name="emails" rows={5} placeholder={"priya@example.com\nRahul Mehta, rahul@example.com"} />
        </div>
        <div>
          <Label htmlFor="file">Or a CSV file</Label>
          <Input id="file" name="file" type="file" accept=".csv,text/csv,text/plain" />
        </div>
        {courseOptions.length ? (
          <div>
            <Label htmlFor="courseId">Give the course</Label>
            <Select id="courseId" name="courseId" defaultValue="">
              <option value="">No course</option>
              {courseOptions.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </Select>
          </div>
        ) : null}
        {groupOptions.length ? (
          <div>
            <Label htmlFor="communityId">Add to the group</Label>
            <Select id="communityId" name="communityId" defaultValue="">
              <option value="">No group</option>
              {groupOptions.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
            </Select>
          </div>
        ) : null}
        <label className="flex items-start gap-2 text-sm text-ink">
          <input type="checkbox" name="invite" defaultChecked className="mt-0.5 accent-brand" />
          <span>Email each of them a sign-in link<span className="block text-xs text-muted">Up to 100 people at a time. Drafts can&apos;t be opened until you publish them.</span></span>
        </label>
      </div>
    </FormDialog>
  ) : null;

  return (
    <div className="space-y-6">
      <div className="-mt-2 flex flex-wrap items-center justify-end gap-2 empty:hidden">
        {list.total ? (
          <a
            href={`${base}/export?${exportQuery}`}
            className={buttonClass("secondary", "md", "gap-1.5 px-3")}
            data-testid="members-export"
          >
            <Download className="size-4" aria-hidden /> Export CSV
          </a>
        ) : null}
        {add}
      </div>
      <form method="get" action={base} className="flex flex-wrap items-end gap-2" data-testid="member-filters">
        <div className="min-w-48 flex-1 max-sm:basis-full">
          <Label htmlFor="q">Search</Label>
          <Input id="q" name="q" defaultValue={filters.q ?? ""} placeholder="Name or email" />
        </div>
        {groupOptions.length ? (
          <div className="max-sm:min-w-0 max-sm:flex-1 max-sm:basis-[calc(50%-0.25rem)]">
            <Label htmlFor="group">Group</Label>
            <Select id="group" name="group" defaultValue={filters.group ?? ""} className="w-auto max-w-56 max-sm:w-full">
              <option value="">Any group</option>
              {groupOptions.map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
            </Select>
          </div>
        ) : null}
        {courseOptions.length ? (
          <div className="max-sm:min-w-0 max-sm:flex-1 max-sm:basis-[calc(50%-0.25rem)]">
            <Label htmlFor="course">Course</Label>
            <Select id="course" name="course" defaultValue={filters.course ?? ""} className="w-auto max-w-56 max-sm:w-full">
              <option value="">Any course</option>
              {courseOptions.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </Select>
          </div>
        ) : null}
        <div className="max-sm:min-w-0 max-sm:flex-1 max-sm:basis-[calc(50%-0.25rem)]">
          <Label htmlFor="role">Role</Label>
          <Select id="role" name="role" defaultValue={filters.role ?? ""} className="w-auto max-sm:w-full">
            <option value="">Everyone</option>
            <option value="member">Members</option>
            <option value="team">Team</option>
            <option value="moderator">Moderators</option>
          </Select>
        </div>
        <div className="max-sm:min-w-0 max-sm:flex-1 max-sm:basis-[calc(50%-0.25rem)]">
          <Label htmlFor="status">Activity</Label>
          <Select id="status" name="status" defaultValue={filters.notStarted ? "not-started" : filters.inactive ? "inactive" : ""} className="w-auto max-sm:w-full">
            <option value="">Any</option>
            {courseOptions.length ? <option value="not-started">Not started</option> : null}
            <option value="inactive">Inactive 30 days</option>
          </Select>
        </div>
        <div className="max-sm:min-w-0 max-sm:flex-1 max-sm:basis-[calc(50%-0.25rem)]">
          <span className="mb-1.5 block text-sm font-medium text-ink">Joined</span>
          <DateRangeInput options={FILTER_DATE_OPTIONS} value={pickedDates(joined)} label="Joined" align="start" className="max-sm:w-full max-sm:justify-between" />
        </div>
        <Button type="submit" variant="secondary">Filter</Button>
        {filtered ? <a href={base} className="px-2 py-2 text-sm text-muted hover:text-ink">Clear</a> : null}
      </form>

      {list.total === 0 ? (
        <EmptyState icon={Users} title="No members yet" action={add}>
          People appear here once they have a course or a group: when they buy, when an automation gives access, or when you add them.
        </EmptyState>
      ) : (
        <MembersTable
          subAccountId={subAccountId}
          timeZone={tz}
          members={list.members.map((m) => ({
            ...m,
            // Only a summary goes to the browser; the panel asks for one person's lists (memberAccessAction).
            courses: { first: m.courses[0]?.title ?? null, count: m.courses.length },
            groups: { first: m.groups[0]?.name ?? null, count: m.groups.length },
            removable: m.courses.some((c) => c.source !== "team") || m.groups.some((g) => g.source !== "team"),
            lastActive: m.lastActive?.toISOString() ?? null,
            stats: { ...m.stats, joinedAt: m.stats.joinedAt?.toISOString() ?? null, lastPostAt: m.stats.lastPostAt?.toISOString() ?? null },
          }))}
          sort={filters.sort ?? "lastActive"}
          dir={filters.dir ?? (filters.sort === "name" ? "asc" : "desc")}
          query={query}
          total={list.total}
          matching={list.matching}
          page={pageNum}
          pageSize={PORTAL_MEMBERS_PAGE}
          pageQuery={exportQuery}
          filtered={filtered}
          showCourses={ctx.courses}
          showGroups={ctx.community}
          courses={courseOptions}
          groups={groupOptions}
          canRemove={canRemove}
          canGive={canAdd}
          canModerate={ctx.community && (ctx.manager || ctx.permissions.includes("community.moderate"))}
        />
      )}
      {canRemove ? <BlockedMembersCard subAccountId={subAccountId} blocked={blocked} timeZone={tz} back={base} /> : null}
    </div>
  );
}
