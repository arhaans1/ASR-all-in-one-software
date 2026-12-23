import { dayBounds, listPortalMembers, PORTAL_MEMBERS_EXPORT_MAX, portalMemberFilters, resolveDateFilter, toCsv } from "@asr/core";
import type { NextRequest } from "next/server";
import { asPortalUser } from "@/lib/learning-portal";
import { requireLearning } from "../../access";

/**
 * "Export CSV" on Members & access (docs/COURSES.md "Members table"): everyone matching the page's filters and sort,
 * with every column of the table, read as the person (RLS). Streamed in batches; up to 10,000 people.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireLearning(subAccountId);
  const sp = request.nextUrl.searchParams;
  const status = sp.get("status");
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const joined = resolveDateFilter(Object.fromEntries(sp), { tz });
  const filters = portalMemberFilters.parse({
    joined: joined.preset === "all" ? undefined : dayBounds(joined, tz),
    q: sp.get("q") ?? undefined,
    group: sp.get("group") ?? undefined,
    course: sp.get("course") ?? undefined,
    role: sp.get("role") ?? undefined,
    notStarted: status === "not-started" || undefined,
    inactive: status === "inactive" || undefined,
    sort: sp.get("sort") ?? undefined,
    dir: sp.get("dir") ?? undefined,
  });
  const { members } = await asPortalUser(ctx.portal.id, (tx) => listPortalMembers(tx, subAccountId, filters, new Date(), PORTAL_MEMBERS_EXPORT_MAX));

  // Days in the account's time zone (the server runs in UTC).
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz });
  const d = (v: Date | null) => (v ? day.format(v) : "");
  const header = [
    "Name",
    "Email",
    "Role",
    ...(ctx.community ? ["Groups"] : []),
    ...(ctx.courses ? ["Courses", "Courses enrolled", "Courses completed", "Modules completed", "Lessons completed", "Progress %", "Watch time (minutes)"] : []),
    "Last active",
    "Active days",
    ...(ctx.community ? ["Posts", "Comments", "Likes received", "Level", "Last post"] : []),
    "Joined",
  ];
  const row = (m: (typeof members)[number]) => [
    m.name,
    m.email,
    m.blocked ? "Blocked" : m.team ? "Team" : m.roles.length ? (m.roles.some((r) => r.role === "admin") ? "Admin" : "Moderator") : "Member",
    ...(ctx.community ? [m.groups.map((g) => g.name).join(", ")] : []),
    ...(ctx.courses
      ? [
          m.courses.map((c) => (c.total ? `${c.title} (${c.done}/${c.total})` : c.title)).join(", "),
          m.courses.length,
          m.stats.coursesCompleted,
          m.stats.modulesCompleted,
          m.stats.lessonsCompleted,
          m.progress == null ? "" : Math.round(m.progress * 100),
          Math.round(m.stats.watchSeconds / 60),
        ]
      : []),
    d(m.lastActive),
    m.stats.activeDays,
    ...(ctx.community ? [m.stats.posts, m.stats.comments, m.stats.likesReceived, m.stats.level, d(m.stats.lastPostAt)] : []),
    d(m.stats.joinedAt),
  ];

  const encoder = new TextEncoder();
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // Byte-order mark so Excel reads Indian names and ₹ correctly.
      controller.enqueue(encoder.encode(`﻿${toCsv([header])}`));
    },
    pull(controller) {
      if (i >= members.length) return controller.close();
      const batch = members.slice(i, i + 500);
      i += batch.length;
      controller.enqueue(encoder.encode(`\r\n${toCsv(batch.map(row))}`));
    },
  });
  const slug = ctx.subAccount.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "members";
  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slug}-members-${day.format(new Date())}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
