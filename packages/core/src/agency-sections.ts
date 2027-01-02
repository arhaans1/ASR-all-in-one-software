import type { AgencySection } from "./permissions-catalog";

/**
 * Which agency menu sections someone sees (docs/HIERARCHY.md "Agency sections"). Each section of the agency menu has a
 * key: `agency_sections.<section>` for the ones added with section permissions, and the checks they already had for
 * the rest (Client delivery, AI settings and skills: their manage keys; Agency settings and Email sending: owners).
 * The sidebar, each page, its server actions and the MCP tools behind it all use {@link canSeeAgencySection}.
 * Platform staff on a support visit see every section (their access is the visit, not a role). Browser-safe.
 */
export type AgencySectionId = AgencySection | "client_delivery" | "ai_settings" | "ai_skills" | "settings" | "email" | "whatsapp_otp" | "ai_lead_check";

export type AgencySectionAccess = {
  role: "owner" | "staff" | "platform_admin";
  permissions: readonly string[];
  /** Assigned to some client accounts only (getAgencyHubAccess): the Client Hub is all they open. */
  assigned?: boolean;
};

/** What a server action or MCP tool of a section someone can't open says. */
export const NO_AGENCY_SECTION = "You don't have access to this part of the agency. Ask an agency owner to add it to your role.";

/** The key a section needs, or "owner" for the owner-only ones. */
export function agencySectionKey(section: AgencySectionId): string | "owner" {
  switch (section) {
    case "client_delivery":
      return "client_delivery.manage";
    case "ai_settings":
      return "ai_settings.manage";
    case "ai_skills":
      return "ai_skills.manage";
    // Agency settings' "AI answer check by subaccount" card (docs/FORMS.md "Who may use it"); team managers have it too.
    case "ai_lead_check":
      return "ai_settings.manage";
    // The WhatsApp OTP card of Agency settings (all that owners' page shows an agency admin; app.can_agency 'team.manage').
    case "whatsapp_otp":
      return "team.manage";
    case "settings":
    case "email":
      return "owner";
    default:
      return `agency_sections.${section}`;
  }
}

export function canSeeAgencySection(access: AgencySectionAccess, section: AgencySectionId): boolean {
  if (access.assigned) return section === "chat";
  if (access.role === "platform_admin") return true;
  const key = agencySectionKey(section);
  if (key === "owner") return access.role === "owner";
  // AI skills sit under AI settings: whoever manages AI settings sees them too.
  if (section === "ai_skills" && access.permissions.includes("ai_settings.manage")) return true;
  if (section === "ai_lead_check" && access.permissions.includes("team.manage")) return true;
  return access.permissions.includes(key);
}

/**
 * Whether someone can change the agency's Meta connection and link or unlink client ad accounts from the agency Meta Ads
 * page (docs/META_ADS.md "Agency view"): the agency's owners, platform staff on a support visit, and agency roles with
 * "Connect Meta and link ad accounts" (agency_meta.connect). The database checks the same (app.can_agency_meta).
 */
export function canConnectAgencyMeta(access: AgencySectionAccess): boolean {
  return access.role !== "staff" || access.permissions.includes("agency_meta.connect");
}

/**
 * Whether someone can change the agency's Google Analytics connection and assign GA4 properties to client accounts
 * (docs/GOOGLE_ANALYTICS.md "Agency"): the agency's owners, platform staff on a support visit, and agency roles with
 * "Connect Google Analytics and assign GA4 properties" (agency_analytics.connect). The database checks the same
 * (app.can_agency_ga).
 */
export function canConnectAgencyAnalytics(access: AgencySectionAccess): boolean {
  return access.role !== "staff" || access.permissions.includes("agency_analytics.connect");
}

/**
 * Whether someone can change the agency's Google Ads connection (ASR's manager account) and link or unlink client
 * customer accounts from the agency Google Ads page (docs/GOOGLE_ADS.md): the agency's owners, platform staff on a
 * support visit, and roles with "Connect Google Ads and link ad accounts". The database checks app.can_agency_google_ads.
 */
export function canConnectAgencyGoogleAds(access: AgencySectionAccess): boolean {
  return access.role !== "staff" || access.permissions.includes("agency_google_ads.connect");
}

/** Section paths under /agency/<id>, in menu order: where someone without the Client accounts list lands instead. */
export const AGENCY_SECTION_PATHS: [AgencySectionId, string][] = [
  ["clients", ""],
  ["board", "/board"],
  ["chat", "/chat"],
  ["plans", "/features"],
  ["templates", "/templates"],
  ["client_delivery", "/client-delivery"],
  ["prospecting", "/prospecting"],
  ["meta_ads", "/meta-ads"],
  ["google_analytics", "/google-analytics"],
  ["google_ads", "/google-ads"],
  ["reports", "/reports"],
  ["revenue", "/revenue"],
  ["activity", "/activity"],
  ["team", "/team"],
  ["roles", "/roles"],
  ["client_tickets", "/help/clients"],
  ["support_access", "/support"],
  ["help", "/help"],
  ["settings", "/settings"],
  ["email", "/email"],
  ["ai_settings", "/ai"],
  ["ai_skills", "/ai/skills"],
  ["ai_spend", "/ai/spend"],
  ["usage", "/usage"],
];

/** The first section someone can open (relative to /agency/<id>), or null when they can open none. */
export function firstAgencySection(access: AgencySectionAccess): string | null {
  return AGENCY_SECTION_PATHS.find(([s]) => canSeeAgencySection(access, s))?.[1] ?? null;
}
