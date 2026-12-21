/**
 * Product modules. Sub-account "users" get an explicit list; agency staff and sub-account
 * admins get everything. Menus are built from this, and the database enforces the same
 * names in its row-level security policies (see packages/db/migrations).
 */
export const MODULES = [
  { key: "contacts", label: "Contacts", available: true },
  { key: "opportunities", label: "Opportunities", available: true },
  { key: "conversations", label: "Conversations", available: true },
  { key: "calendars", label: "Calendars", available: true },
  { key: "funnels", label: "Pages & websites", available: true },
  { key: "automations", label: "Automations", available: true },
  { key: "payments", label: "Payments", available: true },
  { key: "webinars", label: "Webinars", available: true },
  { key: "reporting", label: "Reporting", available: true },
  { key: "courses", label: "Courses", available: true },
  { key: "community", label: "Community", available: true },
  { key: "reputation", label: "Reputation", available: true },
  { key: "social", label: "Social planner", available: true },
  { key: "meta_ads", label: "Meta Ads", available: true },
  { key: "google_ads", label: "Google Ads", available: true },
  { key: "onboarding", label: "Client onboarding", available: true },
  { key: "projects", label: "Projects", available: true },
  { key: "project_studio", label: "Project Studio", available: true },
  { key: "docs", label: "Docs", available: true },
] as const;

export type ModuleKey = (typeof MODULES)[number]["key"];

export const MODULE_KEYS = MODULES.map((m) => m.key) as [ModuleKey, ...ModuleKey[]];

export function isModuleKey(value: string): value is ModuleKey {
  return (MODULE_KEYS as string[]).includes(value);
}

/** The level a user has inside one sub-account. */
export type SubAccountRoleLevel = "platform_admin" | "agency_owner" | "agency_staff" | "admin" | "user";

export function canManage(level: SubAccountRoleLevel): boolean {
  return level !== "user";
}

/** Modules to show in the menu for this user. Only built modules appear. */
/** Modules to show: the ones they can open (for platform admins, every module the plan has switched on). */
export function visibleModules(level: SubAccountRoleLevel, granted: readonly string[]) {
  return MODULES.filter((m) => m.available && granted.includes(m.key));
}

/** URL segment for a module inside /s/[subAccountId]/ (module keys are stable DB names). */
export function modulePath(key: ModuleKey): string {
  return key === "funnels" ? "pages" : key === "meta_ads" ? "meta-ads" : key === "google_ads" ? "google-ads" : key === "project_studio" ? "project-studio" : key;
}
