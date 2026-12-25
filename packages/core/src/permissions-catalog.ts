/**
 * The permission catalog and the system roles: the single source for the database seed
 * (packages/db/migrations/0094_hierarchy_fns.sql is generated from it by
 * `pnpm --filter @asr/core exec tsx scripts/permissions-seed.ts`; a test checks they match) and
 * for the UI. Browser-safe. See docs/HIERARCHY.md.
 *
 * Keys are "<module>.<action>". "<module>.view" is the module's on/off toggle: every other key of
 * a module also needs it. Module names are the ones the row-level security policies already use
 * (packages/core/src/modules.ts), plus dashboard, media, settings, users and project_studio.
 */

export type PermissionLevel = "platform" | "agency" | "sub_account";
export type PermissionDef = {
  key: string;
  module: string;
  level: PermissionLevel;
  label: string;
  /** Off by default; only owners get them unless granted. */
  sensitive?: boolean;
  /** Only the platform owner can switch these on for an agency; then agency owners can assign them. */
  superadminOnly?: boolean;
};

const p = (level: PermissionLevel, module: string, action: string, label: string, flags: { sensitive?: boolean; superadminOnly?: boolean } = {}): PermissionDef => ({
  key: `${module}.${action}`,
  module,
  level,
  label,
  ...(flags.sensitive || flags.superadminOnly ? { sensitive: true } : {}),
  ...(flags.superadminOnly ? { superadminOnly: true } : {}),
});
const sub = (module: string, action: string, label: string, flags?: { sensitive?: boolean; superadminOnly?: boolean }) => p("sub_account", module, action, label, flags);
const agency = (module: string, action: string, label: string, flags?: { sensitive?: boolean; superadminOnly?: boolean }) => p("agency", module, action, label, flags);
const platform = (module: string, action: string, label: string) => p("platform", module, action, label, { sensitive: true });

/** Sub-account modules, in menu order, with their display names: the same as MODULES (modules.ts), plus those that aren't modules there. */
export const SUB_ACCOUNT_MODULES = {
  dashboard: "Dashboard",
  contacts: "Contacts",
  opportunities: "Opportunities",
  conversations: "Conversations & Broadcasts",
  calendars: "Calendars",
  funnels: "Pages, Funnels & Forms",
  automations: "Automations",
  social: "Social planner",
  meta_ads: "Meta Ads",
  google_ads: "Google Ads",
  webinars: "Webinars",
  reputation: "Reputation",
  payments: "Payments",
  courses: "Courses",
  community: "Community",
  project_studio: "Project Studio",
  media: "Library",
  docs: "Docs & sheets (in Library)",
  reporting: "Reporting",
  onboarding: "Onboarding",
  projects: "Project overview",
  settings: "Settings",
  users: "Users",
} as const;
export type SubAccountModule = keyof typeof SUB_ACCOUNT_MODULES;

/**
 * The agency menu's sections that have their own "see it" key (`agency_sections.<action>`), in menu order. Client
 * delivery, AI settings and skills, Agency settings and Email sending keep the checks they already had.
 */
export const AGENCY_SECTION_KEYS = [
  ["clients", "Client accounts list"],
  ["board", "My board"],
  ["projects", "Projects"],
  ["chat", "Team chat"],
  ["plans", "Plans & features"],
  ["templates", "Templates"],
  ["prospecting", "Prospecting"],
  ["meta_ads", "Meta Ads"],
  ["google_analytics", "Google Analytics"],
  ["google_ads", "Google Ads"],
  ["reports", "Reports"],
  ["revenue", "SaaS income"],
  ["activity", "Activity"],
  ["team", "Team"],
  ["roles", "Roles"],
  ["client_tickets", "Client tickets"],
  ["support_access", "Support access"],
  ["help", "Help"],
  ["ai_spend", "AI spend"],
  ["usage", "Plan & usage"],
] as const;
export type AgencySection = (typeof AGENCY_SECTION_KEYS)[number][0];
/** What the built-in Agency manager and Agency staff roles see at agency level. */
export const AGENCY_STAFF_SECTIONS = ["agency_sections.board", "agency_sections.projects", "agency_sections.chat"] as const;

export const PERMISSIONS: PermissionDef[] = [
  // ── Sub-account ──────────────────────────────────────────────────────────────────────
  sub("dashboard", "view", "See the dashboard"),
  sub("contacts", "view", "Open contacts"),
  sub("contacts", "create", "Add contacts"),
  sub("contacts", "edit", "Edit contacts"),
  sub("contacts", "delete", "Delete contacts", { sensitive: true }),
  sub("contacts", "import", "Import contacts"),
  sub("contacts", "export", "Export contacts", { sensitive: true }),
  sub("opportunities", "view", "Open opportunities"),
  sub("opportunities", "create", "Add deals"),
  sub("opportunities", "edit", "Edit and move deals"),
  sub("opportunities", "delete", "Delete deals", { sensitive: true }),
  sub("conversations", "view", "Open conversations"),
  sub("conversations", "send", "Send messages"),
  sub("conversations", "assign", "Assign conversations"),
  sub("conversations", "broadcast", "Send broadcasts"),
  sub("conversations", "whatsapp_qr", "Use unofficial WhatsApp (QR)", { superadminOnly: true }),
  sub("calendars", "view", "Open calendars"),
  sub("calendars", "book", "Book and move appointments"),
  sub("calendars", "manage", "Create and change calendars"),
  sub("funnels", "view", "Open pages, funnels and forms"),
  sub("funnels", "edit", "Edit pages, funnels and forms"),
  sub("funnels", "publish", "Publish pages and funnels"),
  sub("funnels", "delete", "Delete pages, funnels and forms", { sensitive: true }),
  // Every agency and client role has it (migration 1500); it runs on the client's own domain, so a role can have it turned off.
  sub("funnels", "custom_code", "Custom code on pages (head/body scripts)", { sensitive: true }),
  sub("funnels", "domains", "Connect custom domains", { superadminOnly: true }),
  sub("automations", "view", "Open automations"),
  sub("automations", "edit", "Edit automations"),
  sub("automations", "publish", "Turn automations on and off"),
  sub("automations", "delete", "Delete automations", { sensitive: true }),
  sub("payments", "view", "Open payments"),
  sub("payments", "manage", "Products, proposals and invoices"),
  sub("payments", "refund", "Refund payments", { sensitive: true }),
  sub("webinars", "view", "Open webinars"),
  sub("webinars", "edit", "Edit webinars"),
  sub("webinars", "publish", "Publish webinars and go live"),
  sub("reporting", "view", "Open reports"),
  sub("reporting", "export", "Export reports", { sensitive: true }),
  sub("courses", "view", "Open courses"),
  sub("courses", "edit", "Edit courses and give access"),
  sub("community", "view", "Open the community"),
  sub("community", "moderate", "Moderate the community"),
  sub("reputation", "view", "Open Reputation"),
  sub("reputation", "send", "Send review requests"),
  sub("reputation", "manage", "Change review settings"),
  sub("social", "view", "Open the social planner"),
  sub("social", "create", "Write and edit social posts"),
  sub("social", "publish", "Schedule and publish social posts"),
  sub("social", "approve", "Approve social posts"),
  sub("social", "manage", "Connect Facebook and Instagram accounts", { sensitive: true }),
  sub("meta_ads", "view", "Open Meta Ads"),
  sub("meta_ads", "manage", "Connect and change Meta Ads", { sensitive: true }),
  sub("meta_ads", "launch", "Create and activate Meta ad campaigns", { sensitive: true }),
  sub("google_ads", "view", "Open Google Ads"),
  sub("google_ads", "manage", "Connect and change Google Ads", { sensitive: true }),
  sub("onboarding", "view", "Open client onboarding"),
  sub("onboarding", "manage", "Manage client onboarding"),
  sub("projects", "view", "Open projects"),
  sub("projects", "edit", "Edit projects"),
  sub("media", "view", "Open the Library"),
  sub("media", "upload", "Upload to the Library"),
  sub("media", "delete", "Delete from the Library", { sensitive: true }),
  sub("docs", "view", "Open docs"),
  sub("docs", "edit", "Write and edit docs"),
  sub("docs", "delete", "Delete docs", { sensitive: true }),
  sub("settings", "view", "Open settings"),
  sub("settings", "edit", "Change settings, custom fields and values"),
  sub("settings", "integrations", "Connect integrations and keys", { sensitive: true }),
  sub("settings", "billing", "Billing", { sensitive: true }),
  sub("users", "view", "See the team"),
  sub("users", "manage_users", "Invite and change team members", { sensitive: true }),
  sub("users", "impersonate", "Log in as a team member", { superadminOnly: true }),
  sub("project_studio", "view", "Open Project Studio"),
  sub("project_studio", "generate", "Generate with AI", { superadminOnly: true }),
  sub("project_studio", "edit", "Edit drafts"),
  sub("project_studio", "edit_copy", "Edit copy in review", { superadminOnly: true }),
  sub("project_studio", "send_for_review", "Send for review"),
  sub("project_studio", "comment", "Comment"),
  sub("project_studio", "approve", "Approve or request changes"),
  // ── Agency ──────────────────────────────────────────────────────────────────────────
  agency("sub_accounts", "view", "See client accounts"),
  agency("sub_accounts", "create", "Create client accounts"),
  agency("sub_accounts", "edit", "Edit client accounts"),
  agency("sub_accounts", "delete", "Delete client accounts", { sensitive: true }),
  agency("sub_accounts", "transfer", "Move a client account to another agency", { superadminOnly: true }),
  agency("team", "manage", "Invite and change agency staff", { sensitive: true }),
  agency("snapshots", "manage", "Templates"),
  agency("saas_plans", "manage", "Client plans"),
  agency("white_label", "manage", "White-label branding and domains", { sensitive: true }),
  agency("billing", "manage", "Agency billing", { sensitive: true }),
  agency("ai_settings", "manage", "AI settings and keys", { sensitive: true }),
  agency("ai_skills", "manage", "Edit AI generator skills (owner only)", { sensitive: true }),
  agency("api", "write_tokens", "MCP and API write tokens", { superadminOnly: true }),
  agency("tenant", "export", "Export all agency data", { superadminOnly: true }),
  agency("tenant", "hard_delete", "Permanently delete agency data", { superadminOnly: true }),
  agency("agency_meta", "connect", "Connect Meta and link ad accounts", { sensitive: true }),
  agency("agency_analytics", "connect", "Connect Google Analytics and assign GA4 properties", { sensitive: true }),
  agency("agency_google_ads", "connect", "Connect Google Ads and link ad accounts", { sensitive: true }),
  agency("onboarding", "view_secrets", "See logins clients share in onboarding", { sensitive: true }),
  agency("client_delivery", "manage", "Client delivery setup (funnel types, onboarding, Library folders)"),
  // Agency sections: which parts of the agency menu someone sees (each page, its actions and MCP tools check the key;
  // apps/web/src/lib/agency-sections.ts). docs/HIERARCHY.md "Agency sections".
  ...AGENCY_SECTION_KEYS.map(([action, label]) => agency("agency_sections", action, label)),
  // ── Platform ────────────────────────────────────────────────────────────────────────
  platform("platform", "agencies", "Manage agencies"),
  platform("platform", "plans", "Manage plans and entitlements"),
  platform("platform", "superadmin_keys", "Switch on super-admin-only permissions for an agency"),
  platform("platform", "support", "Support access (only with an agency's grant)"),
];

export const PERMISSION_KEYS = new Set(PERMISSIONS.map((x) => x.key));
export const permissionsOf = (level: PermissionLevel) => PERMISSIONS.filter((x) => x.level === level);
export const SUPERADMIN_ONLY_KEYS = PERMISSIONS.filter((x) => x.superadminOnly).map((x) => x.key);

const subKeys = permissionsOf("sub_account");
const agencyKeys = permissionsOf("agency");
const keys = (list: PermissionDef[], keep: (x: PermissionDef) => boolean = () => true) => list.filter(keep).map((x) => x.key);

/** System roles: seeded, not deletable; agencies clone them into custom roles. `rank`: higher can manage lower. */
export const SYSTEM_ROLES = [
  { key: "platform_owner", level: "platform", name: "Platform owner", rank: 1000, permissions: keys(permissionsOf("platform")) },
  { key: "platform_admin", level: "platform", name: "Platform admin", rank: 900, permissions: ["platform.agencies", "platform.plans"] },
  { key: "platform_support", level: "platform", name: "Platform support", rank: 800, permissions: ["platform.support"] },
  // Agency roles also carry the sub-account keys they hold in every sub-account they cover.
  // Super-admin-only keys are included but do nothing until the platform owner switches them on.
  { key: "agency_owner", level: "agency", name: "Agency owner", rank: 700, permissions: [...keys(agencyKeys), ...keys(subKeys)] },
  {
    key: "agency_admin",
    level: "agency",
    name: "Agency admin",
    rank: 600,
    permissions: [...keys(agencyKeys, (x) => !["billing.manage", "white_label.manage", "sub_accounts.transfer", "tenant.export", "tenant.hard_delete", "ai_skills.manage", "agency_meta.connect", "agency_analytics.connect", "agency_google_ads.connect"].includes(x.key)), ...keys(subKeys, (x) => x.key !== "settings.billing")],
  },
  { key: "agency_manager", level: "agency", name: "Agency manager", rank: 500, permissions: ["sub_accounts.view", ...AGENCY_STAFF_SECTIONS, ...keys(subKeys, (x) => !["settings.billing", "users.impersonate"].includes(x.key))] },
  { key: "agency_staff", level: "agency", name: "Agency staff", rank: 400, permissions: ["sub_accounts.view", ...AGENCY_STAFF_SECTIONS, ...keys(subKeys, (x) => (!x.sensitive && x.module !== "users" && x.module !== "settings") || x.key === "funnels.custom_code")] },
  // Client-side roles never include super-admin-only keys: once switched on, they're given one by one.
  { key: "sub_owner", level: "sub_account", name: "Account owner", rank: 300, permissions: keys(subKeys, (x) => !x.superadminOnly) },
  { key: "sub_admin", level: "sub_account", name: "Account admin", rank: 200, permissions: keys(subKeys, (x) => !x.superadminOnly && x.key !== "settings.billing") },
  // Members get modules one by one (membership overrides); the role itself only opens the dashboard. Custom code on pages
  // does nothing until they have the Pages module.
  { key: "sub_member", level: "sub_account", name: "Team member", rank: 100, permissions: ["dashboard.view", "funnels.custom_code"] },
  { key: "client_reviewer", level: "sub_account", name: "Client reviewer", rank: 50, permissions: ["dashboard.view", "reporting.view", "project_studio.view", "project_studio.comment", "project_studio.approve", "social.view", "social.approve"] },
] as const satisfies readonly { key: string; level: PermissionLevel; name: string; rank: number; permissions: readonly string[] }[];
export type SystemRoleKey = (typeof SYSTEM_ROLES)[number]["key"];

/**
 * Keys the Agency owner role always keeps when an agency edits it (app.owner_role_locked_keys), so someone can always
 * see the client accounts and manage roles and the team (and open the Client accounts, Team and Roles pages). docs/HIERARCHY.md "Editing system roles".
 */
export const AGENCY_OWNER_LOCKED_KEYS = ["sub_accounts.view", "team.manage", "agency_sections.clients", "agency_sections.team", "agency_sections.roles"] as const;

/** The keys a module grants to a "Team member" who has that module (the old per-module access): everything but sensitive keys. */
export const moduleMemberKeys = (module: string) => subKeys.filter((x) => x.module === module && !x.sensitive).map((x) => x.key);

export const DATA_SCOPES = { all: "All records", team: "Their team's records", assigned: "Only records assigned to them" } as const;
export type DataScope = keyof typeof DATA_SCOPES;

// ── Features (plans and gating; docs/HIERARCHY.md phase 3) ────────────────────────────────

export type FeatureState = "enabled" | "locked" | "hidden";
export const FEATURE_STATES: Record<FeatureState, string> = { enabled: "On", locked: "Locked (shown with an upgrade prompt)", hidden: "Hidden" };
/** hidden < locked < enabled: a client account can never be above its agency's entitlement. */
export const stateRank = (s: FeatureState) => ({ hidden: 0, locked: 1, enabled: 2 })[s];

/**
 * Features a plan can switch: each gates a module (every "<module>.*" key) or one key. Out of plan:
 * "hidden" (gone from menus, pages and APIs) or "locked" (shown with an upgrade prompt; nothing runs).
 */
export type FeatureDef = { key: string; label: string; gates: string; defaultState: FeatureState };
export const FEATURES: FeatureDef[] = [
  { key: "contacts", label: "Contacts", gates: "contacts", defaultState: "enabled" },
  { key: "opportunities", label: "Opportunities", gates: "opportunities", defaultState: "enabled" },
  { key: "conversations", label: "Conversations and broadcasts", gates: "conversations", defaultState: "enabled" },
  { key: "whatsapp_qr", label: "Unofficial WhatsApp (QR)", gates: "conversations.whatsapp_qr", defaultState: "enabled" },
  { key: "calendars", label: "Calendars", gates: "calendars", defaultState: "enabled" },
  { key: "funnels", label: "Pages, funnels and forms", gates: "funnels", defaultState: "enabled" },
  { key: "automations", label: "Automations (workflows)", gates: "automations", defaultState: "enabled" },
  { key: "payments", label: "Payments", gates: "payments", defaultState: "enabled" },
  { key: "webinars", label: "Webinars", gates: "webinars", defaultState: "enabled" },
  { key: "reporting", label: "Reporting", gates: "reporting", defaultState: "enabled" },
  { key: "courses", label: "Courses (memberships)", gates: "courses", defaultState: "enabled" },
  { key: "community", label: "Community", gates: "community", defaultState: "enabled" },
  { key: "reputation", label: "Reputation (reviews)", gates: "reputation", defaultState: "enabled" },
  { key: "social", label: "Social planner", gates: "social", defaultState: "enabled" },
  { key: "meta_ads", label: "Meta Ads", gates: "meta_ads", defaultState: "enabled" },
  { key: "google_ads", label: "Google Ads", gates: "google_ads", defaultState: "enabled" },
  { key: "onboarding", label: "Client onboarding", gates: "onboarding", defaultState: "enabled" },
  { key: "projects", label: "Projects", gates: "projects", defaultState: "enabled" },
  { key: "media", label: "Media", gates: "media", defaultState: "enabled" },
  { key: "docs", label: "Docs", gates: "docs", defaultState: "enabled" },
  { key: "project_studio", label: "Project Studio", gates: "project_studio", defaultState: "enabled" },
];
export const FEATURE_KEYS = new Set(FEATURES.map((f) => f.key));

/** Platform plans for agencies (ASR → agency): the keys agencies.plan already uses. */
export const PLATFORM_PLANS = [
  { key: "free", name: "Free" },
  { key: "starter", name: "Starter" },
  { key: "pro", name: "Pro" },
  { key: "unlimited", name: "Unlimited" },
] as const;
