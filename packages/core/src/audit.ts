import {
  auditLog,
  contacts,
  customFieldDefinitions,
  customValues,
  opportunities,
  pipelines,
  profiles,
  subAccounts,
  type UserTx,
} from "@asr/db";
import { and, desc, eq, lt, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

const ENTITY_LABEL: Record<string, string> = {
  agencies: "agency settings",
  agency_members: "agency team member",
  sub_accounts: "client account",
  sub_account_members: "team member",
  contacts: "contact",
  contact_notes: "note",
  pipelines: "pipeline",
  pipeline_stages: "pipeline stage",
  opportunities: "deal",
  invitations: "invitation",
  custom_field_definitions: "custom field",
  custom_values: "custom value",
  platform_admins: "super admin",
};

const VERB: Record<string, string> = { insert: "added", update: "updated", delete: "deleted" };

const COLUMN_LABEL: Record<string, string> = {
  first_name: "first name",
  last_name: "last name",
  company_name: "company",
  custom_fields: "custom fields",
  stage_id: "stage",
  lost_reason: "lost reason",
  owner_user_id: "owner",
  accepted_at: "accepted",
  revoked_at: "cancelled",
  token_hash: "link",
  expires_at: "expiry",
};

export type AuditEntry = {
  id: string;
  at: Date;
  actorName: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  subAccountId: string | null;
  subAccountName: string | null;
  label: string | null;
  changed: string[];
  /** e.g. "updated deal" */
  summary: string;
};

const target = alias(profiles, "target_profile");

/**
 * Recent activity, newest first. Row-level security limits it to what the viewer may see:
 * agency staff see the whole agency, a client admin sees their client account.
 */
export async function listAuditLog(
  tx: UserTx,
  scope: { agencyId: string; subAccountId?: string; entityId?: string },
  opts: { limit?: number; before?: Date } = {},
): Promise<AuditEntry[]> {
  const where: SQL[] = [eq(auditLog.agencyId, scope.agencyId)];
  if (scope.subAccountId) where.push(eq(auditLog.subAccountId, scope.subAccountId));
  if (scope.entityId) where.push(eq(auditLog.entityId, scope.entityId));
  if (opts.before) where.push(lt(auditLog.createdAt, opts.before));

  const rows = await tx
    .select({
      id: auditLog.id,
      at: auditLog.createdAt,
      action: auditLog.action,
      entityType: auditLog.entityType,
      entityId: auditLog.entityId,
      subAccountId: auditLog.subAccountId,
      metadata: auditLog.metadata,
      actorName: sql<string | null>`coalesce(${profiles.fullName}, ${profiles.email})`,
      subAccountName: subAccounts.name,
      contactName: sql<string | null>`nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), '')`,
      contactEmail: contacts.email,
      dealTitle: opportunities.title,
      pipelineName: pipelines.name,
      fieldLabel: customFieldDefinitions.label,
      valueName: customValues.name,
      targetName: sql<string | null>`coalesce(${target.fullName}, ${target.email})`,
    })
    .from(auditLog)
    .leftJoin(profiles, eq(profiles.id, auditLog.actorUserId))
    .leftJoin(subAccounts, eq(subAccounts.id, auditLog.subAccountId))
    .leftJoin(contacts, and(eq(auditLog.entityType, "contacts"), eq(contacts.id, auditLog.entityId)))
    .leftJoin(opportunities, and(eq(auditLog.entityType, "opportunities"), eq(opportunities.id, auditLog.entityId)))
    .leftJoin(pipelines, and(eq(auditLog.entityType, "pipelines"), eq(pipelines.id, auditLog.entityId)))
    .leftJoin(customFieldDefinitions, and(eq(auditLog.entityType, "custom_field_definitions"), eq(customFieldDefinitions.id, auditLog.entityId)))
    .leftJoin(customValues, and(eq(auditLog.entityType, "custom_values"), eq(customValues.id, auditLog.entityId)))
    .leftJoin(target, and(sql`${auditLog.entityType} in ('agency_members', 'sub_account_members')`, eq(target.id, auditLog.entityId)))
    .where(and(...where))
    .orderBy(desc(auditLog.createdAt))
    .limit(Math.min(opts.limit ?? 50, 200));

  return rows.map((r) => {
    const changed = Array.isArray((r.metadata as { changed?: unknown }).changed)
      ? ((r.metadata as { changed: string[] }).changed ?? []).map((c) => COLUMN_LABEL[c] ?? c.replace(/_/g, " "))
      : [];
    const entity = ENTITY_LABEL[r.entityType] ?? r.entityType.replace(/_/g, " ");
    return {
      id: r.id,
      at: r.at,
      actorName: r.actorName,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      subAccountId: r.subAccountId,
      subAccountName: r.subAccountName,
      label: r.contactName ?? r.contactEmail ?? r.dealTitle ?? r.pipelineName ?? r.fieldLabel ?? r.valueName ?? r.targetName ?? null,
      changed,
      summary: `${VERB[r.action] ?? r.action} ${entity}`,
    };
  });
}
