import { communityComments, communityModerationHides, communityPosts, communityReports, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";

/**
 * Reports and hiding (docs/COMMUNITY.md "Reports and hiding"). Members report a post, comment or member; moderators
 * in the portal and the team in the app resolve or dismiss reports and hide posts and comments from everyone. Hidden
 * content stays in the database and is left out by the portal's functions for everyone but moderators.
 */

export const POST_REPORT_REASONS = ["spam", "harassment", "inappropriate", "other"] as const;
export type PostReportReason = (typeof POST_REPORT_REASONS)[number];
export const POST_REPORT_REASON_LABELS: Record<PostReportReason, string> = {
  spam: "Spam or selling",
  harassment: "Harassment or bullying",
  inappropriate: "Inappropriate content",
  other: "Something else",
};
export type ReportTarget = "post" | "comment" | "member";

const one = async <T>(tx: UserTx, q: ReturnType<typeof sql>) => (await tx.execute<{ r: T }>(sql`select ${q} as r`))[0]?.r ?? null;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Portal (withService after the signed student session) ───────────────────────────────────────────────────────────

/** A member reports something. A second report of the same thing while the first is open just answers the first. */
export async function reportContent(tx: UserTx, sub: string, contactId: string, target: { type: ReportTarget; id: string }, reason: PostReportReason, note?: string | null) {
  if (!UUID.test(target.id) || !["post", "comment", "member"].includes(target.type)) throw new UserFacingError("That's gone.");
  if (!POST_REPORT_REASONS.includes(reason)) throw new UserFacingError("Pick a reason.");
  try {
    const r = await one<{ id: string; created: boolean }>(
      tx,
      sql`app.community_report(${sub}, ${contactId}, ${target.type}, ${target.id}::uuid, ${reason}, ${(note ?? "").trim().slice(0, 500) || null})`,
    );
    if (!r) throw new UserFacingError("That's gone, or you can't report it.");
    return r;
  } catch (error) {
    if (hasPgCode(error, "54000")) throw new UserFacingError("You have many open reports. The moderators will look at them soon.");
    if (hasPgCode(error, "22023")) throw new UserFacingError(/yourself/.test(String((error as { cause?: { message?: string } }).cause?.message)) ? "You can't report yourself." : "Pick a reason.");
    throw error;
  }
}

export type ModReport = {
  report_id: string;
  target_type: ReportTarget;
  target_id: string;
  post_id: string | null;
  reports: number;
  reasons: PostReportReason[];
  note: string | null;
  first_at: string;
  hidden: boolean;
  preview: { title?: string | null; body?: string; author: { name: string; team?: boolean; contact_id?: string | null } } | null;
};
/** Open reports a portal moderator can act on in this community. Null: not a moderator here. */
export async function moderatorReports(tx: UserTx, sub: string, contactId: string, communityId: string) {
  return UUID.test(communityId) ? one<ModReport[]>(tx, sql`app.student_mod_reports(${sub}, ${contactId}, ${communityId}::uuid)`) : null;
}
export async function moderatorResolveReport(tx: UserTx, sub: string, contactId: string, reportId: string, status: "resolved" | "dismissed") {
  const ok = UUID.test(reportId) && (await one<boolean>(tx, sql`app.student_mod_resolve_report(${sub}, ${contactId}, ${reportId}::uuid, ${status})`));
  if (!ok) throw new UserFacingError("That report is gone, or you can't act on it.");
}
/** A portal moderator hides (or shows again) a post or comment for everyone. Also resolves its open reports. */
export async function moderatorHide(tx: UserTx, sub: string, contactId: string, target: { type: "post" | "comment"; id: string }, hidden: boolean) {
  const ok = UUID.test(target.id) && (await one<boolean>(tx, sql`app.student_mod_hide(${sub}, ${contactId}, ${target.type}, ${target.id}::uuid, ${hidden})`));
  if (!ok) throw new UserFacingError("That's gone, or you can't moderate it.");
}

// ── Team (its own session, RLS) ─────────────────────────────────────────────────────────────────────────────────────

export type CommunityReportRow = {
  id: string;
  targetType: ReportTarget;
  postId: string | null;
  commentId: string | null;
  memberContactId: string | null;
  reason: PostReportReason;
  note: string | null;
  status: "open" | "resolved" | "dismissed";
  createdAt: Date;
  reporter: string;
  target: { title: string | null; body: string | null; author: string | null; communityId: string | null; hidden: boolean };
};

/** Reports for the account (newest first), open ones by default, optionally of one portal. */
export async function listCommunityReports(tx: UserTx, subAccountId: string, opts: { status?: "open" | "resolved" | "dismissed" | "all"; portalId?: string; limit?: number } = {}): Promise<CommunityReportRow[]> {
  const status = opts.status ?? "open";
  const rows = await tx
    .select({
      id: communityReports.id,
      targetType: communityReports.targetType,
      postId: communityReports.postId,
      commentId: communityReports.commentId,
      memberContactId: communityReports.memberContactId,
      reason: communityReports.reason,
      note: communityReports.note,
      status: communityReports.status,
      createdAt: communityReports.createdAt,
      reporter: sql<string>`coalesce((select nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), '') from contacts c where c.id = ${communityReports.reporterContactId}), 'Member')`,
      targetTitle: sql<string | null>`(select p.title from community_posts p where p.id = coalesce(${communityReports.postId}, (select c.post_id from community_comments c where c.id = ${communityReports.commentId})))`,
      targetBody: sql<string | null>`coalesce((select left(p.body, 400) from community_posts p where p.id = ${communityReports.postId}), (select left(c.body, 400) from community_comments c where c.id = ${communityReports.commentId}))`,
      // Names through the team's own contacts access (RLS); "Member" when it can't read contacts.
      targetAuthor: sql<string | null>`(select nullif(btrim(concat_ws(' ', ct.first_name, ct.last_name)), '') from contacts ct where ct.id = coalesce(${communityReports.memberContactId},
        (select p.author_contact_id from community_posts p where p.id = ${communityReports.postId}),
        (select c.author_contact_id from community_comments c where c.id = ${communityReports.commentId})))`,
      communityId: sql<string | null>`(select p.community_id from community_posts p where p.id = coalesce(${communityReports.postId}, (select c.post_id from community_comments c where c.id = ${communityReports.commentId})))`,
      hidden: sql<boolean>`exists (select 1 from community_moderation_hides h where h.post_id = ${communityReports.postId} or h.comment_id = ${communityReports.commentId})`,
    })
    .from(communityReports)
    .where(
      and(
        eq(communityReports.subAccountId, subAccountId),
        status === "all" ? undefined : eq(communityReports.status, status),
        opts.portalId ? eq(communityReports.portalId, opts.portalId) : undefined,
      ),
    )
    .orderBy(desc(communityReports.createdAt))
    .limit(Math.min(opts.limit ?? 200, 500));
  return rows.map(({ targetTitle, targetBody, targetAuthor, communityId, hidden, ...r }) => ({
    ...(r as Omit<CommunityReportRow, "target">),
    target: { title: targetTitle, body: targetBody, author: targetAuthor, communityId, hidden },
  }));
}

/** Resolves or dismisses a report and every other open report about the same thing. */
export async function resolveCommunityReport(tx: UserTx, subAccountId: string, userId: string, reportId: string, status: "resolved" | "dismissed") {
  const [r] = await tx.select().from(communityReports).where(and(eq(communityReports.subAccountId, subAccountId), eq(communityReports.id, reportId)));
  if (!r) throw new UserFacingError("That report is gone.");
  const same = r.postId ? eq(communityReports.postId, r.postId) : r.commentId ? eq(communityReports.commentId, r.commentId) : eq(communityReports.memberContactId, r.memberContactId!);
  try {
    const rows = await tx
      .update(communityReports)
      .set({ status, resolvedByUserId: userId, resolvedAt: new Date() })
      .where(and(eq(communityReports.subAccountId, subAccountId), eq(communityReports.status, "open"), eq(communityReports.targetType, r.targetType), same))
      .returning({ id: communityReports.id });
    return rows.length;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins and moderators can resolve reports.");
    throw error;
  }
}

/** The team hides a post or comment from members (or shows it again). Resolves open reports about it when hiding. */
export async function setCommunityHidden(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, target: { type: "post" | "comment"; id: string }, hidden: boolean) {
  const table = target.type === "post" ? communityPosts : communityComments;
  const [found] = await tx.select({ id: table.id }).from(table).where(and(eq(table.subAccountId, scope.subAccountId), eq(table.id, target.id)));
  if (!found) throw new UserFacingError(`That ${target.type} is gone.`);
  const col = target.type === "post" ? communityModerationHides.postId : communityModerationHides.commentId;
  try {
    if (hidden) {
      await tx
        .insert(communityModerationHides)
        .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, postId: target.type === "post" ? target.id : null, commentId: target.type === "comment" ? target.id : null, hiddenByUserId: scope.userId })
        .onConflictDoNothing();
      const reportCol = target.type === "post" ? communityReports.postId : communityReports.commentId;
      await tx
        .update(communityReports)
        .set({ status: "resolved", resolvedByUserId: scope.userId, resolvedAt: new Date() })
        .where(and(eq(communityReports.subAccountId, scope.subAccountId), eq(communityReports.status, "open"), eq(reportCol, target.id)));
    } else {
      await tx.delete(communityModerationHides).where(and(eq(communityModerationHides.subAccountId, scope.subAccountId), eq(col, target.id)));
    }
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins and moderators can hide posts and comments.");
    throw error;
  }
}

/** Whether these posts are hidden by a moderator (the team's own views). */
export async function hiddenPostIds(tx: UserTx, subAccountId: string): Promise<Set<string>> {
  const rows = await tx.select({ id: communityModerationHides.postId }).from(communityModerationHides).where(eq(communityModerationHides.subAccountId, subAccountId));
  return new Set(rows.map((r) => r.id).filter((x): x is string => !!x));
}
