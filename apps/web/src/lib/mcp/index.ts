import "server-only";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { makeCtx, toolRegistrar, type McpCtx, type McpIdentity, type ToolFn } from "./context";
import { assertToolSection } from "./agency-sections";
import { aiBuildTools } from "./tools-ai-build";
import { aiBrainTools } from "./tools-ai-brain";
import { customPageTools } from "./tools-custom-pages";
import { bulkTools } from "./tools-bulk";
import { exportTools } from "./tools-exports";
import { platformAdminTools } from "./tools-platform-admin";
import { supportAccessTools } from "./tools-support-access";
import { readExtraTools } from "./tools-read-extras";
import { calendarTools } from "./tools-calendars";
import { communityTools } from "./tools-community";
import { crmTools } from "./tools-crm";
import { documentTools } from "./tools-documents";
import { docTools } from "./tools-docs";
import { sheetTools } from "./tools-sheets";
import { helpTools } from "./tools-help";
import { supportTools } from "./tools-support";
import { domainTools } from "./tools-domains";
import { emailTools } from "./tools-email";
import { agencyEmailTools } from "./tools-agency-email";
import { emailSettingsTools } from "./tools-email-settings";
import { broadcastTools } from "./tools-broadcasts";
import { engageTools } from "./tools-engage";
import { listTools } from "./tools-lists";
import { lmsTools } from "./tools-lms";
import { portalTools } from "./tools-portals";
import { communityStructureTools } from "./tools-community-structure";
import { communityEngagementTools } from "./tools-community-engagement";
import { communityRewardsTools } from "./tools-community-rewards";
import { communityGrowthTools } from "./tools-community-growth";
import { communityAppTools } from "./tools-community-apps";
import { communityFeedTools } from "./tools-community-feed";
import { communityAuthorTools } from "./tools-community-authors";
import { communityMessageTools } from "./tools-community-messages";
import { funnelTypeTools } from "./tools-funnel-types";
import { libraryTools } from "./tools-library";
import { lifecycleTools } from "./tools-lifecycle";
import { adminExtraTools } from "./tools-admin-extras";
import { agencyExtraTools } from "./tools-agency-extras";
import { teamTools } from "./tools-teams";
import { templateTools } from "./tools-templates";
import { onboardingLockTools } from "./tools-onboarding-lock";
import { planTools } from "./tools-plans";
import { contactExtraTools } from "./tools-contact-extras";
import { contactFileTools } from "./tools-contact-files";
import { roleTools } from "./tools-roles";
import { documentExtraTools } from "./tools-document-extras";
import { editTools } from "./tools-edits";
import { embedTools } from "./tools-embeds";
import { mediaTools } from "./tools-media";
import { uploadTools } from "./tools-uploads";
import { driveTools } from "./tools-drive";
import { metaAdsTools } from "./tools-meta-ads";
import { googleAnalyticsTools } from "./tools-google-analytics";
import { clarityTools } from "./tools-clarity";
import { metaViewTools } from "./tools-meta-views";
import { moreTools } from "./tools-more";
import { webinarManageTools } from "./tools-webinars-manage";
import { pageTools } from "./tools-pages";
import { pageManageTools } from "./tools-pages-manage";
import { pageTreeTools } from "./tools-page-tree";
import { paidVslTools } from "./tools-paid-vsl";
import { goalTools } from "./tools-goals";
import { reputationTools } from "./tools-reputation";
import { pipelineTools } from "./tools-pipelines";
import { paymentOptionTools } from "./tools-payment-options";
import { productTools } from "./tools-products";
import { paymentManageTools } from "./tools-payments-manage";
import { trackingTools } from "./tools-tracking";
import { paymentGatewayTools } from "./tools-payment-gateway";
import { projectTools } from "./tools-projects";
import { commHubTools } from "./tools-comm-hub";
import { pushTools } from "./tools-push";
import { accountExtraTools } from "./tools-account-extras";
import { prospectingTools } from "./tools-prospecting";
import { settingsTools } from "./tools-settings";
import { siteTools } from "./tools-sites";
import { socialTools } from "./tools-social";
import { studioTools } from "./tools-studio";
import { whatsappTools } from "./tools-whatsapp";
import { importTools } from "./tools-imports";
import { channelTools } from "./tools-channels";
import { workspaceTools } from "./tools-workspace";

export type { McpIdentity } from "./context";

/**
 * The MCP server for one signed-in person (OAuth) or one old access key. Every tool runs as that
 * person, so row-level security limits it to what their role allows.
 */
export function buildMcpServer(identity: McpIdentity, origin: string) {
  const server = new McpServer(
    { name: "asr-all-in-one", version: "2.0.0" },
    {
      instructions:
        "ASR All-in-One: a CRM for agencies and their client accounts. Call list_workspaces first and pass a client account's id as sub_account_id. " +
        "Read before you change anything; ask the user before sending messages, publishing pages, deleting, or turning automations on. " +
        "Pages are either typed sections (list_section_types; edited by clicking in the app) or whole HTML documents (create_website_page, for custom websites); use only facts from get_brand_kit or the user.",
    },
  );
  const ctx = makeCtx(identity, origin);
  const register = toolRegistrar(server);
  // Old access keys promised "edit pages in this client account": they keep exactly those tools.
  const LEGACY = new Set(["list_workspaces", "get_workspace", "get_brand_kit", "list_section_types", "list_pages", "get_page", "create_page", "update_page", "update_section", "publish_page", "list_forms", "list_calendars"]);
  // Agency-level tools also check the agency section they belong to (docs/HIERARCHY.md "Agency sections").
  const tool: typeof register = (name, description, input, run, opts) => {
    if (identity.fixedSubAccountId && !LEGACY.has(name)) return;
    register(name, description, input, async (args) => {
      await assertToolSection(ctx.as, ctx.userId, name, args);
      return run(args);
    }, opts);
  };
  registerTools(tool, ctx);
  return server;
}

/** Every tool there is, handed to `tool` (the MCP server, and the app's own AI agents: src/lib/agents/tools.ts). */
export function registerTools(tool: ToolFn, ctx: McpCtx) {
  workspaceTools(tool, ctx);
  crmTools(tool, ctx);
  pipelineTools(tool, ctx);
  goalTools(tool, ctx);
  reputationTools(tool, ctx);
  engageTools(tool, ctx);
  broadcastTools(tool, ctx);
  calendarTools(tool, ctx);
  emailTools(tool, ctx);
  emailSettingsTools(tool, ctx);
  agencyEmailTools(tool, ctx);
  listTools(tool, ctx);
  socialTools(tool, ctx);
  communityTools(tool, ctx);
  prospectingTools(tool, ctx);
  settingsTools(tool, ctx);
  pageTools(tool, ctx);
  pageManageTools(tool, ctx);
  pageTreeTools(tool, ctx);
  paidVslTools(tool, ctx);
  domainTools(tool, ctx);
  siteTools(tool, ctx);
  mediaTools(tool, ctx);
  uploadTools(tool, ctx);
  driveTools(tool, ctx);
  libraryTools(tool, ctx);
  funnelTypeTools(tool, ctx);
  lifecycleTools(tool, ctx);
  adminExtraTools(tool, ctx);
  agencyExtraTools(tool, ctx);
  teamTools(tool, ctx);
  templateTools(tool, ctx);
  onboardingLockTools(tool, ctx);
  aiBrainTools(tool, ctx);
  planTools(tool, ctx);
  contactExtraTools(tool, ctx);
  contactFileTools(tool, ctx);
  roleTools(tool, ctx);
  documentExtraTools(tool, ctx);
  editTools(tool, ctx);
  embedTools(tool, ctx);
  moreTools(tool, ctx);
  webinarManageTools(tool, ctx);
  lmsTools(tool, ctx);
  portalTools(tool, ctx);
  communityStructureTools(tool, ctx);
  communityEngagementTools(tool, ctx);
  communityRewardsTools(tool, ctx);
  communityGrowthTools(tool, ctx);
  communityAppTools(tool, ctx);
  communityFeedTools(tool, ctx);
  communityAuthorTools(tool, ctx);
  communityMessageTools(tool, ctx);
  productTools(tool, ctx);
  paymentOptionTools(tool, ctx);
  paymentManageTools(tool, ctx);
  trackingTools(tool, ctx);
  paymentGatewayTools(tool, ctx);
  documentTools(tool, ctx);
  docTools(tool, ctx);
  sheetTools(tool, ctx);
  helpTools(tool, ctx);
  supportTools(tool, ctx);
  projectTools(tool, ctx);
  commHubTools(tool, ctx);
  studioTools(tool, ctx);
  whatsappTools(tool, ctx);
  importTools(tool, ctx);
  channelTools(tool, ctx);
  metaAdsTools(tool, ctx);
  googleAnalyticsTools(tool, ctx);
  clarityTools(tool, ctx);
  metaViewTools(tool, ctx);
  pushTools(tool, ctx);
  accountExtraTools(tool, ctx);
  aiBuildTools(tool, ctx);
  customPageTools(tool, ctx);
  bulkTools(tool, ctx);
  exportTools(tool, ctx);
  platformAdminTools(tool, ctx);
  supportAccessTools(tool, ctx);
  readExtraTools(tool, ctx);
}
