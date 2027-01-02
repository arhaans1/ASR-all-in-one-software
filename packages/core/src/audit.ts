import {
  auditLog,
  contacts,
  customFieldDefinitions,
  customValues,
  opportunities,
  pipelines,
  profiles,
  subAccounts,
  supportGrants,
  type UserTx,
} from "@asr/db";
import { and, desc, eq, gte, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { descNullsLast } from "./sql-order";

const ENTITY_LABEL: Record<string, string> = {
  agencies: "agency settings",
  agency_members: "agency team member",
  sub_accounts: "client account",
  sub_account_members: "team member",
  team_member_phones: "team member's phone number",
  team_whatsapp_sends: "team WhatsApp notification",
  contacts: "contact",
  contact_notes: "note",
  messages: "message",
  conversations: "conversation",
  contact_tasks: "task",
  pipelines: "pipeline",
  pipeline_stages: "pipeline stage",
  opportunities: "deal",
  invitations: "invitation",
  custom_field_definitions: "custom field",
  custom_values: "custom value",
  platform_admins: "super admin",
  support_grants: "support access",
  impersonation_sessions: "log in as session",
  memberships: "permissions",
  membership_overrides: "permission exception",
  roles: "role",
  snapshots: "template",
  client_onboardings: "client onboarding",
  // Client Hub and Team Chat (docs/COMM-HUB.md).
  comm_messages: "Client Hub message",
  comm_conversations: "Client Hub chat",
  comm_conversation_members: "Client Hub chat member",
  comm_topics: "Client Hub topic",
  comm_attachments: "Client Hub file",
  comm_hub_webhooks: "Team Chat webhook",
  comm_tickets: "Client Hub ticket",
  comm_meetings: "Client Hub meeting",
  meeting_agency_access: "Notetaker for the agency",
  meeting_account_access: "Notetaker for an account",
  ai_agent_agency_access: "AI agents for the agency",
  ai_agent_account_access: "AI agents for an account",
  ai_brains: "AI agent training",
  ai_brain_documents: "AI agent training document",
  ai_voice_keys: "voice AI key",
  voice_agent_calls: "Account Manager call",
  voice_call_schedules: "scheduled Account Manager call",
  voice_meeting_types: "meeting the Account Manager books",
  comm_calls: "call",
  comm_callbacks: "callback request",
  comm_voice_notes: "voice note",
  comm_call_settings: "call settings",
  comm_call_rooms: "group call",
  comm_call_room_members: "person on a group call",
  team_chat_messages: "team chat message",
  whatsapp_qr_auth: "WhatsApp (QR) sign-in data",
  whatsapp_templates: "WhatsApp template",
  messaging_channels: "messaging channel",
  contact_tags: "contact tag",
  contact_files: "contact file",
  contact_calls: "call log",
  form_submissions: "form response",
  forms: "form",
  funnels: "funnel",
  funnel_steps: "funnel step",
  pages: "page",
  page_versions: "page version",
  websites: "website",
  workflows: "automation",
  workflow_versions: "automation version",
  broadcasts: "broadcast",
  email_templates: "email template",
  appointments: "appointment",
  calendars: "calendar",
  courses: "course",
  course_modules: "course module",
  course_lessons: "lesson",
  course_enrollments: "course access",
  communities: "community group",
  community_posts: "community post",
  community_comments: "community comment",
  community_scheduled_posts: "scheduled community post",
  // One "Transfer posts" run (app.community_transfer_posts; docs/COMMUNITY.md "Post as and changing authors").
  community_author_transfers: "community post authors",
  community_members: "community member",
  products: "product",
  orders: "order",
  subscriptions: "subscription",
  coupons: "coupon",
  invoices: "invoice",
  billing_documents: "document",
  media_assets: "library file",
  media_folders: "library folder",
  projects: "project",
  project_tasks: "project task",
  project_phases: "project phase",
  project_notes: "project note",
  team_tasks: "team task",
  team_notes: "team note",
  studio_items: "Project Studio draft",
  docs: "doc",
  sheets: "sheet",
  social_posts: "social post",
  domains: "domain",
  sending_domains: "email sending domain",
  ai_jobs: "AI job",
  ai_usage_events: "AI usage",
  ai_price_book: "AI price",
  api_tokens: "access key",
  client_intake: "onboarding form answers",
  client_intake_secrets: "onboarding login",
  webinars: "webinar",
  webinar_registrations: "webinar registration",
};

/** Tables whose rows are deleted by setting deleted_at, with no way back. */
const SOFT_DELETED = new Set(["comm_messages", "team_chat_messages", "messages", "member_chat_messages"]);

/** A table without a label above, in words: "meta_ad_accounts" → "Meta ad account". */
export function auditEntityLabel(table: string): string {
  return ENTITY_LABEL[table] ?? entityWords(table);
}

function entityWords(table: string): string {
  const words = table
    .replace(/^comm_/, "client_hub_")
    .split("_")
    .map((w) => ({ ai: "AI", meta: "Meta", whatsapp: "WhatsApp", qr: "(QR)", kb: "help", vsl: "VSL", client: "client", hub: "Hub" })[w] ?? w)
    .join(" ")
    .replace(/^client Hub/, "Client Hub");
  // The last word in the singular: "messages" → "message", "categories" → "category" (not "status", "access").
  return words.replace(/(\w+?)(ies|s)$/, (m, stem: string, end: string) => (/(ss|us|is)$/.test(m) ? m : end === "ies" ? `${stem}y` : stem));
}

const VERB: Record<string, string> = { insert: "added", update: "updated", delete: "deleted" };

const COLUMN_LABEL: Record<string, string> = {
  first_name: "first name",
  last_name: "last name",
  company_name: "company",
  custom_fields: "custom fields",
  stage_id: "stage",
  lost_reason: "lost reason",
  owner_user_id: "owner",
  author_user_id: "author",
  accepted_at: "accepted",
  revoked_at: "cancelled",
  token_hash: "link",
  expires_at: "expiry",
  deleted_at: "deleted",
  archived_at: "archived",
  body: "text",
  edited_at: "edited",
};

export type AuditEntry = {
  id: string;
  at: Date;
  actorName: string | null;
  /** The real person, when the change was made while logged in as the actor. */
  impersonatorName: string | null;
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
const impersonator = alias(profiles, "impersonator_profile");

export type AuditFilters = { actorUserId?: string; impersonatorUserId?: string; impersonatedOnly?: boolean; action?: "insert" | "update" | "delete"; entityType?: string; /** First and last instant (the end not included), e.g. from dayBounds. */ from?: Date; to?: Date };

/**
 * Recent activity, newest first. Row-level security limits it to what the viewer may see:
 * agency staff see the whole agency, a client admin sees their client account.
 */
export async function listAuditLog(
  tx: UserTx,
  scope: { agencyId: string; subAccountId?: string; entityId?: string; /** A contact's History: its own changes and its notes' and tasks'. */ contactId?: string },
  /** before: the last entry shown (its id), for the next page; a date still works for older links. */
  opts: { limit?: number; before?: Date | string } & AuditFilters = {},
): Promise<AuditEntry[]> {
  const where: SQL[] = [eq(auditLog.agencyId, scope.agencyId)];
  if (scope.subAccountId) where.push(eq(auditLog.subAccountId, scope.subAccountId));
  if (scope.entityId) where.push(eq(auditLog.entityId, scope.entityId));
  if (scope.contactId) {
    // Notes and tasks are logged under their own ids; a deleted one no longer has a contact to match.
    // The `= any(array(...))` prefilter lists the same ids so audit_log_entity_idx finds the rows: the OR alone made
    // Postgres scan the agency's whole log and run its RLS check on every row first (~100 ms on 2,600 rows).
    where.push(sql`${auditLog.entityId} = any(array(select ${scope.contactId}::uuid
      union all select n.id from public.contact_notes n where n.contact_id = ${scope.contactId}
      union all select k.id from public.contact_tasks k where k.contact_id = ${scope.contactId}))`);
    where.push(sql`(${auditLog.entityId} = ${scope.contactId}
      or (${auditLog.entityType} = 'contact_notes' and ${auditLog.entityId} in (select n.id from public.contact_notes n where n.contact_id = ${scope.contactId}))
      or (${auditLog.entityType} = 'contact_tasks' and ${auditLog.entityId} in (select k.id from public.contact_tasks k where k.contact_id = ${scope.contactId})))`);
  }
  if (typeof opts.before === "string") {
    // Keyset on (created_at, id) at full precision: one transaction logs many rows with the same time, and a
    // JavaScript date drops the microseconds, so "older than this time" skipped entries at a page's edge.
    const at = sql`(select b.created_at from public.audit_log b where b.id = ${opts.before}::uuid)`;
    where.push(sql`${auditLog.createdAt} <= ${at}`, sql`(${auditLog.createdAt}, ${auditLog.id}) < (${at}, ${opts.before}::uuid)`);
  } else if (opts.before) where.push(lt(auditLog.createdAt, opts.before));
  if (opts.actorUserId) where.push(eq(auditLog.actorUserId, opts.actorUserId));
  if (opts.impersonatorUserId) where.push(eq(auditLog.impersonatorUserId, opts.impersonatorUserId));
  if (opts.impersonatedOnly) where.push(isNotNull(auditLog.impersonatorUserId));
  if (opts.action) where.push(eq(auditLog.action, opts.action));
  if (opts.entityType) where.push(eq(auditLog.entityType, opts.entityType));
  if (opts.from) where.push(gte(auditLog.createdAt, opts.from));
  if (opts.to) where.push(lt(auditLog.createdAt, opts.to));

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
      impersonatorName: sql<string | null>`coalesce(${impersonator.fullName}, ${impersonator.email})`,
      subAccountName: subAccounts.name,
      contactName: sql<string | null>`nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), '')`,
      contactEmail: contacts.email,
      dealTitle: opportunities.title,
      pipelineName: pipelines.name,
      fieldLabel: customFieldDefinitions.label,
      valueName: customValues.name,
      targetName: sql<string | null>`coalesce(${target.fullName}, ${target.email})`,
      grantKind: supportGrants.kind,
    })
    .from(auditLog)
    .leftJoin(profiles, eq(profiles.id, auditLog.actorUserId))
    .leftJoin(impersonator, eq(impersonator.id, auditLog.impersonatorUserId))
    .leftJoin(subAccounts, eq(subAccounts.id, auditLog.subAccountId))
    .leftJoin(contacts, and(eq(auditLog.entityType, "contacts"), eq(contacts.id, auditLog.entityId)))
    .leftJoin(opportunities, and(eq(auditLog.entityType, "opportunities"), eq(opportunities.id, auditLog.entityId)))
    .leftJoin(pipelines, and(eq(auditLog.entityType, "pipelines"), eq(pipelines.id, auditLog.entityId)))
    .leftJoin(customFieldDefinitions, and(eq(auditLog.entityType, "custom_field_definitions"), eq(customFieldDefinitions.id, auditLog.entityId)))
    .leftJoin(customValues, and(eq(auditLog.entityType, "custom_values"), eq(customValues.id, auditLog.entityId)))
    .leftJoin(target, and(sql`${auditLog.entityType} in ('agency_members', 'sub_account_members')`, eq(target.id, auditLog.entityId)))
    .leftJoin(supportGrants, and(eq(auditLog.entityType, "support_grants"), eq(supportGrants.id, auditLog.entityId)))
    .where(and(...where))
    .orderBy(descNullsLast(auditLog.createdAt), desc(auditLog.id))
    .limit(Math.min(opts.limit ?? 50, 200));

  return rows.map((r) => {
    const changed = Array.isArray((r.metadata as { changed?: unknown }).changed)
      ? ((r.metadata as { changed: string[] }).changed ?? []).map((c) => COLUMN_LABEL[c] ?? c.replace(/_/g, " "))
      : [];
    const entity = auditEntityLabel(r.entityType);
    // Messages are deleted by setting deleted_at (and never brought back): "deleted", not "updated … (text, deleted)".
    const softDeleted = r.action === "update" && SOFT_DELETED.has(r.entityType) && Array.isArray((r.metadata as { changed?: unknown }).changed) && (r.metadata as { changed: string[] }).changed.includes("deleted_at");
    return {
      id: r.id,
      at: r.at,
      actorName: r.actorName,
      impersonatorName: r.impersonatorName,
      action: r.action,
      entityType: r.entityType,
      entityId: r.entityId,
      subAccountId: r.subAccountId,
      subAccountName: r.subAccountName,
      label:
        r.contactName ?? r.contactEmail ?? r.dealTitle ?? r.pipelineName ?? r.fieldLabel ?? r.valueName ?? r.targetName ??
        // Deleted messages and conversations carry their own (app.delete_conversation_message / app.delete_conversations).
        (typeof (r.metadata as { label?: unknown }).label === "string" ? (r.metadata as { label: string }).label : null),
      changed: softDeleted ? [] : changed,
      summary: r.grantKind === "owner_visit" ? ownerVisitSummary(r.action, r.subAccountId, changed) : `${softDeleted ? "deleted" : (VERB[r.action] ?? r.action)} ${entity}`,
    };
  });
}

/** A platform owner visit (app.owner_open): opening it, ending it early. */
function ownerVisitSummary(action: string, subAccountId: string | null, changed: string[]) {
  const what = subAccountId ? "client account" : "agency";
  if (action === "insert") return `opened the ${what} (platform owner visit)`;
  if (changed.includes("cancelled")) return `ended a platform owner visit to the ${what}`;
  return `${VERB[action] ?? action} a platform owner visit`;
}

/** People who appear in an agency's activity (as actor or as the real person behind "log in as"), for filters. */
export async function listAuditPeople(tx: UserTx, agencyId: string) {
  // A skip scan: each step asks the (agency, actor) index for the next person after the last one, so it reads about one
  // log row per person instead of the whole log (row-level security checked every row it read: 80 ms on 3,000 rows,
  // growing with the log). RLS still applies to every row read: a row the viewer may not see is skipped like before.
  return tx.execute<{ id: string; name: string }>(sql`
    with recursive actors(id) as (
      (select a.actor_user_id from ${auditLog} a
        where a.agency_id = ${agencyId}::uuid and a.actor_user_id is not null order by a.actor_user_id limit 1)
      union all
      select (select a.actor_user_id from ${auditLog} a
        where a.agency_id = ${agencyId}::uuid and a.actor_user_id > actors.id order by a.actor_user_id limit 1)
      from actors where actors.id is not null
    ), impersonators(id) as (
      (select a.impersonator_user_id from ${auditLog} a
        where a.agency_id = ${agencyId}::uuid and a.impersonator_user_id is not null order by a.impersonator_user_id limit 1)
      union all
      select (select a.impersonator_user_id from ${auditLog} a
        where a.agency_id = ${agencyId}::uuid and a.impersonator_user_id > impersonators.id order by a.impersonator_user_id limit 1)
      from impersonators where impersonators.id is not null
    )
    select p.id, coalesce(p.full_name, p.email) as name
    from (select id from actors union select id from impersonators) ids join ${profiles} p on p.id = ids.id
    order by 2, 1 limit 200`);
}
