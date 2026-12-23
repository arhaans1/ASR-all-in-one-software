import "server-only";
import {
  createMetaAd,
  createMetaAdset,
  listLiveMetaAds,
  listLiveMetaAdsets,
  listLiveMetaCampaigns,
  LIVE_STATUSES,
  metaAdsetBudgetInput,
  metaAdsetUpdateInput,
  metaCampaignUpdateInput,
  metaObjectId,
  metaRunStatus,
  setMetaObjectStatus,
  updateMetaAdset,
  updateMetaCampaign,
} from "@asr/core";
import { metaLaunchInput } from "@asr/core/meta-ads-launch-spec";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

type Access = (subAccountId?: string) => Promise<{ scope: { subAccountId: string } }>;

const accountArg = {
  ad_account_id: z.string().max(40).optional().describe("A linked ad account (act_… id from list_meta_ad_accounts). Leave out to look for the id in every linked one."),
};
const listArgs = {
  ad_account_id: z.string().max(40).optional().describe("A linked ad account (act_… id from list_meta_ad_accounts). Leave out for the first linked one (or the one the campaign or ad set is in)."),
  limit: z.number().int().min(1).max(100).default(25),
  after: z.string().max(1000).optional().describe("nextCursor from the previous page."),
};
const ASK = "Always ask the user before setting ACTIVE: it can start spending.";
const AMOUNTS = "Amounts are in the ad account's currency (e.g. rupees), never minor units.";
const NEXT_ACTIVATE = "Created in Meta, paused. Show the user the settings and ask before calling set_meta_object_status with ACTIVE (it can start spending).";

/**
 * Live Meta campaigns, ad sets and ads for AI tools (docs/META_ADS.md "Managing live campaigns"): any object in a linked
 * ad account, made with the launcher or in Ads Manager. Looking needs the Meta Ads module, changing anything the
 * meta_ads.launch permission (checked here and again in the database). Core makes sure every id is in an ad account
 * linked to the client account.
 */
export function metaManageTools(tool: ToolFn, ctx: McpCtx, access: { viewer: Access; launcher: Access; metaErrors: <T>(fn: () => Promise<T>) => Promise<T> }) {
  const { viewer, launcher, metaErrors } = access;

  tool(
    "list_live_meta_campaigns",
    "Campaigns in a linked ad account, live from Meta, including ones made directly in Ads Manager (list_meta_campaigns only has the launcher's): objective, status, effective_status, budgets, budget_level (campaign = CBO, adset = ABO), spend cap, special ad categories and delivery issues. " +
      `Filter by effective status; pass nextCursor as after for the next page. ${AMOUNTS}`,
    { ...subArg, ...listArgs, status: z.array(z.enum(LIVE_STATUSES.campaign)).max(10).optional() },
    async ({ sub_account_id, ad_account_id, status, limit, after }) => {
      const a = await viewer(sub_account_id);
      const { rows, ...page } = await metaErrors(() => listLiveMetaCampaigns(ctx.as, a.scope.subAccountId, { adAccountId: ad_account_id, status, limit, after }));
      return { ...page, campaigns: rows };
    },
    { readOnly: true },
  );

  tool(
    "list_live_meta_adsets",
    "Ad sets live from Meta, in a linked ad account or one campaign (campaign_id), including ones made in Ads Manager: status, budgets, optimisation goal, bid, pixel / event (promoted_object), full targeting (locations, age, gender, interests, placements), schedule and delivery issues. " +
      `Pass nextCursor as after for the next page. ${AMOUNTS}`,
    { ...subArg, ...listArgs, campaign_id: metaObjectId.optional(), status: z.array(z.enum(LIVE_STATUSES.adset)).max(10).optional() },
    async ({ sub_account_id, ad_account_id, campaign_id, status, limit, after }) => {
      const a = await viewer(sub_account_id);
      const { rows, ...page } = await metaErrors(() => listLiveMetaAdsets(ctx.as, a.scope.subAccountId, { adAccountId: ad_account_id, campaignId: campaign_id, status, limit, after }));
      return { ...page, adsets: rows };
    },
    { readOnly: true },
  );

  tool(
    "list_live_meta_ads",
    "Ads live from Meta, in a linked ad account, one campaign (campaign_id) or one ad set (adset_id), including ones made in Ads Manager: status, the creative (texts, thumbnail, link, call to action, Page, Instagram account, URL parameters), delivery and review issues, and tracking specs. Pass nextCursor as after for the next page.",
    { ...subArg, ...listArgs, campaign_id: metaObjectId.optional(), adset_id: metaObjectId.optional(), status: z.array(z.enum(LIVE_STATUSES.ad)).max(12).optional() },
    async ({ sub_account_id, ad_account_id, campaign_id, adset_id, status, limit, after }) => {
      const a = await viewer(sub_account_id);
      const { rows, currency: _currency, ...page } = await metaErrors(() => listLiveMetaAds(ctx.as, a.scope.subAccountId, { adAccountId: ad_account_id, campaignId: campaign_id, adsetId: adset_id, status, limit, after }));
      return { ...page, ads: rows };
    },
    { readOnly: true },
  );

  tool(
    "set_meta_object_status",
    `Turn any live campaign, ad set or ad on (ACTIVE) or off (PAUSED), made with the launcher or in Ads Manager. ${ASK} Only that object changes: an ad runs once its ad set and campaign are ACTIVE too.`,
    { ...subArg, ...accountArg, object_type: z.enum(["campaign", "adset", "ad"]), object_id: metaObjectId, status: metaRunStatus },
    async ({ sub_account_id, ad_account_id, object_type, object_id, status }) => {
      const a = await launcher(sub_account_id);
      return metaErrors(() => setMetaObjectStatus(ctx.as, a.scope.subAccountId, { kind: object_type, id: object_id, status, adAccountId: ad_account_id }));
    },
    { destructive: true, strict: true },
  );

  const campaign = metaCampaignUpdateInput.shape;
  tool(
    "update_meta_campaign",
    "Change any live campaign, made with the launcher or in Ads Manager: name, daily_budget or lifetime_budget (campaign-budget / CBO campaigns only; for ABO change the ad sets with update_meta_adset), spend_cap (null removes it) and status. Only what you pass changes, right away. " +
      `${AMOUNTS} Confirm budget changes with the user. ${ASK}`,
    { ...subArg, ...accountArg, campaign_id: metaObjectId, name: campaign.name, daily_budget: campaign.dailyBudget, lifetime_budget: campaign.lifetimeBudget, spend_cap: campaign.spendCap, status: campaign.status },
    async (i) => {
      const a = await launcher(i.sub_account_id);
      const change = { name: i.name, dailyBudget: i.daily_budget, lifetimeBudget: i.lifetime_budget, spendCap: i.spend_cap, status: i.status };
      return metaErrors(() => updateMetaCampaign(ctx.as, a.scope.subAccountId, i.campaign_id, change, { adAccountId: i.ad_account_id }));
    },
    { destructive: true, strict: true },
  );

  const adset = metaAdsetUpdateInput.shape;
  tool(
    "update_meta_adset",
    "Change any live ad set, made with the launcher or in Ads Manager: name, daily_budget or lifetime_budget (ABO only; when the campaign has the budget use update_meta_campaign), bid_amount (bid or cost cap), end_time (null: no end), status, optimization_goal and targeting. " +
      "targeting takes the same parts as create_meta_campaign's adset (locations, ageMin, ageMax, gender, interests, advantageAudience, placements); each part you pass replaces that part, the rest (custom audiences, exclusions…) stays. " +
      `Targeting, goal and big budget changes can restart Meta's learning phase. ${AMOUNTS} Confirm budget changes with the user. ${ASK}`,
    {
      ...subArg,
      ...accountArg,
      adset_id: metaObjectId,
      name: adset.name,
      daily_budget: adset.dailyBudget,
      lifetime_budget: adset.lifetimeBudget,
      bid_amount: adset.bidAmount,
      end_time: adset.endTime,
      status: adset.status,
      optimization_goal: adset.optimizationGoal,
      targeting: adset.targeting,
      dsa_payor: adset.dsaPayor,
      dsa_beneficiary: adset.dsaBeneficiary,
    },
    async (i) => {
      const a = await launcher(i.sub_account_id);
      const change = {
        name: i.name,
        dailyBudget: i.daily_budget,
        lifetimeBudget: i.lifetime_budget,
        bidAmount: i.bid_amount,
        endTime: i.end_time,
        status: i.status,
        optimizationGoal: i.optimization_goal,
        targeting: i.targeting,
        dsaPayor: i.dsa_payor,
        dsaBeneficiary: i.dsa_beneficiary,
      };
      return metaErrors(() => updateMetaAdset(ctx.as, a.scope.subAccountId, i.adset_id, change, { adAccountId: i.ad_account_id }));
    },
    { destructive: true, strict: true },
  );

  tool(
    "create_meta_adset",
    "Add a new ad set to any existing campaign, made with the launcher or in Ads Manager. adset takes the same settings as create_meta_campaign (audience, manual or Advantage+ placements, pixel and conversion event, schedule; advantageAudience is off unless set). " +
      `Pass budget (type, amount) only when the campaign uses ad set budgets (ABO); a campaign budget (CBO) is shared. bid_amount is for bid or cost cap bidding. Always created PAUSED, with no ads: add them with create_meta_ad. ${AMOUNTS}`,
    { ...subArg, ...accountArg, campaign_id: metaObjectId, adset: metaLaunchInput.shape.adset, budget: metaAdsetBudgetInput.optional(), bid_amount: adset.bidAmount, identity: metaLaunchInput.shape.identity.optional() },
    async ({ sub_account_id, ad_account_id, campaign_id, adset, budget, bid_amount, identity }) => {
      const a = await launcher(sub_account_id);
      const r = await metaErrors(() => createMetaAdset(ctx.as, a.scope.subAccountId, campaign_id, { adset, budget, bidAmount: bid_amount, identity }, { adAccountId: ad_account_id }));
      return { ...r, next: `Add ads with create_meta_ad (adset_id ${r.adsetId}). ${NEXT_ACTIVATE}` };
    },
  );

  tool(
    "create_meta_ad",
    "Add a new ad to any existing ad set, made with the launcher or in Ads Manager, from an image or video in the client's Library (ad.mediaPath). ad takes the same settings as create_meta_campaign: primaryText, headline, description, callToAction, url, utm (the campaign, ad set and ad ids are added unless utm.ids is false; extra adds more) and advantageCreative (every Advantage+ creative enhancement and music is sent as off unless enabled). " +
      "identity defaults to the ad account's saved Page / Instagram. Always created PAUSED. While Meta prepares a video it returns status PROCESSING and creates nothing: call again with the same settings after about a minute (the upload is reused).",
    { ...subArg, ...accountArg, adset_id: metaObjectId, ad: metaLaunchInput.shape.ad, identity: metaLaunchInput.shape.identity.optional() },
    async ({ sub_account_id, ad_account_id, adset_id, ad, identity }) => {
      const a = await launcher(sub_account_id);
      const r = await metaErrors(() => createMetaAd(ctx.as, a.scope.subAccountId, adset_id, { ad, identity }, { adAccountId: ad_account_id }));
      return { ...r, next: r.status === "PROCESSING" ? "Meta is still preparing the video: call create_meta_ad again with the same settings in about a minute." : NEXT_ACTIVATE };
    },
  );
}
