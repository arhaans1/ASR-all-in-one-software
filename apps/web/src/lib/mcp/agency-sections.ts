import { canSeeAgencySection, getAgencyAccess, NO_AGENCY_SECTION, UserFacingError, type AgencySectionId } from "@asr/core";
import type { UserTx } from "@asr/db";

/**
 * The agency menu section behind each agency-level MCP tool (docs/HIERARCHY.md "Agency sections"): a tool called with
 * an agency_id runs only for people whose role opens that section, the same check as the sidebar, the page and its
 * server actions. Every tool that takes agency_id is either here or in {@link AGENCY_TOOLS_UNGATED}
 * (test/mcp-agency-sections.test.ts keeps it that way).
 */
export const AGENCY_TOOL_SECTIONS: Record<string, AgencySectionId> = {
  // Client accounts list
  list_agency_clients: "clients",
  create_client_account: "clients",
  update_client_account: "clients",
  delete_client_account: "clients",
  list_deleted_client_accounts: "clients",
  restore_client_account: "clients",
  list_client_onboardings: "clients",
  dismiss_client_onboarding: "clients",
  // My board
  get_team_board: "board",
  list_previous_done: "board",
  archive_team_tasks: "board",
  unassign_team_task: "board",
  add_team_task: "board",
  update_team_task: "board",
  delete_team_task: "board",
  hand_team_task: "board",
  list_team_notes: "chat",
  save_team_note: "chat",
  // Projects (with agency_id and no sub_account_id: every client's projects)
  list_projects: "projects",
  // Team chat
  list_team_chats: "chat",
  get_team_chat: "chat",
  post_team_chat: "chat",
  // Client Hub (docs/COMM-HUB.md)
  comm_hub_list_conversations: "chat",
  comm_hub_list_topics: "chat",
  comm_hub_read_messages: "chat",
  comm_hub_post_message: "chat",
  comm_hub_create_topic: "chat",
  comm_hub_move_message: "chat",
  comm_hub_list_groups: "chat",
  comm_hub_create_group: "chat",
  list_call_recordings: "chat",
  get_call_recording_transcript: "chat",
  list_team_chat_webhooks: "chat",
  create_team_chat_webhook: "chat",
  update_team_chat_webhook: "chat",
  rotate_team_chat_webhook_secret: "chat",
  test_team_chat_webhook: "chat",
  delete_team_chat_webhook: "chat",
  // Plans & features
  list_client_plans: "plans",
  save_client_plan: "plans",
  delete_client_plan: "plans",
  set_plan_feature: "plans",
  set_plan_template: "plans",
  set_client_plan: "plans",
  set_client_feature: "plans",
  get_agency_entitlements: "plans",
  list_upgrade_requests: "plans",
  resolve_upgrade_request: "plans",
  list_client_billing: "plans",
  set_client_grace_days: "plans",
  set_client_paused: "plans",
  get_client_plan_payment_link: "plans",
  // Templates
  list_templates: "templates",
  create_template: "templates",
  load_template: "templates",
  refresh_template: "templates",
  list_template_accounts: "templates",
  push_template: "templates",
  share_template: "templates",
  import_shared_template: "templates",
  delete_template: "templates",
  // Client delivery
  list_agency_funnel_types: "client_delivery",
  get_agency_funnel_type: "client_delivery",
  create_agency_funnel_type: "client_delivery",
  update_agency_funnel_type: "client_delivery",
  archive_agency_funnel_type: "client_delivery",
  add_builtin_agency_funnel_type: "client_delivery",
  reorder_agency_funnel_types: "client_delivery",
  get_onboarding_steps: "client_delivery",
  update_onboarding_steps: "client_delivery",
  get_intake_form: "client_delivery",
  update_intake_form: "client_delivery",
  get_client_delivery: "client_delivery",
  start_client_delivery: "client_delivery",
  set_library_template: "client_delivery",
  apply_library_template: "client_delivery",
  get_onboarding_video: "client_delivery",
  set_onboarding_video: "client_delivery",
  // Prospecting
  run_website_audit: "prospecting",
  list_website_audits: "prospecting",
  get_website_audit: "prospecting",
  delete_website_audit: "prospecting",
  // Meta Ads
  list_meta_clients: "meta_ads",
  get_meta_agency_summary: "meta_ads",
  list_agency_meta_ad_accounts: "meta_ads",
  link_client_meta_ad_account: "meta_ads",
  unlink_client_meta_ad_account: "meta_ads",
  disconnect_agency_meta: "meta_ads",
  disconnect_client_meta: "meta_ads",
  // Google Analytics (docs/GOOGLE_ANALYTICS.md)
  list_ga_clients: "google_analytics",
  disconnect_agency_ga: "google_analytics",
  // Reports, Activity
  get_agency_report: "reports",
  get_activity_log: "activity",
  // Team
  list_agency_team: "team",
  set_agency_member_role: "team",
  rename_agency_member: "team",
  set_agency_member_phone: "team",
  remove_agency_member: "team",
  list_agency_staff_access: "team",
  set_staff_access: "team",
  invite_agency_member: "team",
  list_agency_invitations: "team",
  resend_agency_invitation: "team",
  revoke_agency_invitation: "team",
  // Roles
  list_agency_roles: "roles",
  create_agency_role: "roles",
  update_agency_role: "roles",
  reset_agency_role: "roles",
  delete_agency_role: "roles",
  set_agency_role_default: "roles",
  // Tickets (from client accounts)
  list_support_inbox: "client_tickets",
  get_agency_support_settings: "client_tickets",
  update_agency_support_settings: "client_tickets",
  ask_asr_about_ticket: "client_tickets",
  // Support access
  list_support_access: "support_access",
  grant_support_access: "support_access",
  extend_support_access: "support_access",
  revoke_support_access: "support_access",
  // Help (the agency's own tickets and chats with ASR; with sub_account_id they're a client account's instead)
  create_support_ticket: "help",
  ask_support: "help",
  list_support_tickets: "help",
  // AI settings, AI skills, AI spend
  get_agency_ai_settings: "ai_settings",
  get_ai_agent_training: "ai_settings",
  update_ai_agent_training: "ai_settings",
  add_ai_agent_document: "ai_settings",
  remove_ai_agent_document: "ai_settings",
  list_ai_agent_actions: "ai_settings",
  list_voice_agent_calls: "ai_settings",
  set_ai_key_model: "ai_settings",
  remove_ai_key: "ai_settings",
  set_ai_routing: "ai_settings",
  set_ai_price: "ai_settings",
  set_ai_budget: "ai_settings",
  set_client_agency_ai: "ai_settings",
  list_ai_skills: "ai_skills",
  get_ai_skill: "ai_skills",
  update_ai_skill: "ai_skills",
  get_ai_spend: "ai_spend",
  // Plan & usage
  get_agency_usage: "usage",
  get_agency_storage: "usage",
  set_client_storage_limit: "usage",
  list_client_email_usage: "usage",
  set_client_email_limit: "usage",
  resume_client_email: "usage",
  get_agency_billing: "usage",
  save_agency_billing_details: "usage",
  change_agency_plan: "usage",
  cancel_agency_plan: "usage",
  get_agency_invoice: "usage",
};

/** Tools that take agency_id or sub_account_id: with sub_account_id they work in that client account, not the agency. */
export const AGENCY_OR_CLIENT_TOOLS = new Set(["list_projects", "create_support_ticket", "ask_support", "list_support_tickets"]);

/**
 * Tools with agency_id that keep their own check: platform staff's tools, and the owner-only settings (Agency settings,
 * Email sending, the app domain, the mailbox and phone checkers, alert emails), which already refuse anyone but agency owners.
 */
export const AGENCY_TOOLS_UNGATED = new Set([
  "get_platform_agency",
  "set_agency_plan",
  "admin_update_agency",
  "delete_agency",
  "restore_agency",
  "open_agency_as_owner",
  "set_platform_agency",
  "set_agency_entitlement",
  "list_agency_superadmin_keys",
  "set_agency_superadmin_key",
  "get_agency_settings",
  "update_agency_settings",
  "set_agency_logo",
  "set_app_domain",
  "check_app_domain",
  "remove_app_domain",
  "get_mailbox_checker",
  "set_mailbox_checker",
  "get_phone_checker",
  "set_phone_checker",
  "test_phone_checker",
  "get_lead_check_accounts",
  "set_lead_check_accounts",
  "get_ai_lead_check_accounts",
  "set_ai_lead_check_accounts",
  "get_ai_lead_check_agencies",
  "set_agency_ai_lead_check",
  "get_agency_alert_emails",
  "set_agency_alert_emails",
  "get_agency_email_settings",
  "add_agency_email_domain",
  "verify_agency_email_domain",
  "set_agency_default_email_domain",
  "set_agency_email_domain_replies",
  "remove_agency_email_domain",
  "send_test_sign_in_email",
]);

/**
 * Refuses the call when it's for an agency section the person's role doesn't open. Someone who isn't on the agency's
 * team at all is left to the tool's own check (which says so).
 */
export async function assertToolSection(
  as: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  userId: string,
  name: string,
  args: unknown,
): Promise<void> {
  const section = AGENCY_TOOL_SECTIONS[name];
  const a = (args ?? {}) as { agency_id?: unknown; sub_account_id?: unknown };
  if (!section || typeof a.agency_id !== "string") return;
  if (AGENCY_OR_CLIENT_TOOLS.has(name) && a.sub_account_id) return;
  const agencyId = a.agency_id;
  const access = await as((tx) => getAgencyAccess(tx, userId, agencyId));
  if (access && !canSeeAgencySection(access, section)) throw new UserFacingError(NO_AGENCY_SECTION);
}
