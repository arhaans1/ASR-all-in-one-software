import "server-only";
import {
  adsManagerUrl,
  AdsError,
  getAgencyAccess,
  getMetaLaunch,
  getMetaLink,
  launchBuilderData,
  launchMetaCampaign,
  listAdAccounts,
  listAgencyMetaLinks,
  listMetaLaunches,
  listSubAccounts,
  metaClientState,
  metaConnectionStatus,
  metaClientFor,
  metaLaunchLiveStatus,
  refreshMetaAssets,
  saveMetaLaunchDraft,
  searchLocations,
  searchTargeting,
  setMetaLaunchActive,
  UserFacingError,
  visibleModules,
  type LaunchView,
} from "@asr/core";
import { metaLaunchInput } from "@asr/core/meta-ads-launch-spec";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * The Meta Ads launcher for AI tools (docs/META_ADS.md "MCP tools"): look up the linked ad account, its Pages,
 * Instagram accounts and pixels, search interests and locations, create a campaign (the same settings as the
 * builder; created PAUSED) and activate or pause it. Everything runs as the signed-in person: the Meta Ads module to
 * look, the "Create and activate Meta ad campaigns" permission (meta_ads.launch) to create, read the account's Meta
 * connection and change anything. Tokens are never returned.
 */
export function metaAdsTools(tool: ToolFn, ctx: McpCtx) {
  const viewer = async (subAccountId?: string) => {
    const a = await ctx.account(subAccountId);
    if (!visibleModules(a.level, a.modules).some((m) => m.key === "meta_ads")) throw new UserFacingError("Meta Ads isn't turned on for you in this client account.");
    return a;
  };
  const launcher = async (subAccountId?: string) => {
    const a = await viewer(subAccountId);
    if (a.level !== "platform_admin" && !a.permissions.includes("meta_ads.launch")) throw new UserFacingError("You don't have permission to create Meta campaigns in this client account.");
    return a;
  };
  /** The linked ad account and a Meta client for it (the account's own token, or the agency's). */
  const connection = (subAccountId: string) =>
    ctx.as(async (tx) => {
      const link = await getMetaLink(tx, subAccountId);
      if (!link?.adAccountId) throw new UserFacingError("No Meta ad account is linked to this client account yet (Meta Ads → Settings).");
      const client = await metaClientFor(tx, subAccountId);
      if (!client) throw new UserFacingError("Meta isn't connected for this client account.");
      return { link, client };
    });
  const metaErrors = async <T>(fn: () => Promise<T>) => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof AdsError) throw new UserFacingError(e.message);
      throw e;
    }
  };
  /** A launch record as tools see it: ids, status, Meta's error and the Ads Manager link. */
  const describe = (l: LaunchView) => ({
    id: l.id,
    name: l.name,
    status: l.status,
    step: l.step,
    adAccountId: l.adAccountId,
    meta: l.ids,
    effectivePlacements: l.effectivePlacements,
    error: l.error,
    errorDetail: l.errorDetail ? { fbtraceId: l.errorDetail.fbtraceId, blame: l.errorDetail.blame } : null,
    launchedAt: l.launchedAt,
    activatedAt: l.activatedAt,
    adsManagerUrl: adsManagerUrl(l.adAccountId, l.ids.campaign),
  });
  const withUrl = (sub: string, l: LaunchView) => ({ ...describe(l), appUrl: `${ctx.origin}/s/${sub}/meta-ads/launch/${l.id}` });
  const next = (l: LaunchView) =>
    l.status === "processing"
      ? "Meta is still preparing the video: call launch_meta_campaign with this id again in about a minute."
      : l.status === "failed"
        ? "Meta refused it (see error). Fix the settings with a new create_meta_campaign, or call launch_meta_campaign to retry."
        : l.status === "paused"
          ? "Created in Meta, paused. Show the user the settings and ask before calling set_meta_campaign_active (it starts spending)."
          : null;

  if (!ctx.fixedSubAccountId) {
    tool(
      "list_meta_clients",
      "An agency's client accounts with their Meta Ads status (linked, not_linked or token_issue), the linked ad account and which connection it uses " +
        "(the agency's system user or the client's own). Agency members only. Then call get_meta_ads_report with a client's sub_account_id.",
      { agency_id: z.uuid() },
      async ({ agency_id }) => {
        if (!(await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agency_id)))) throw new UserFacingError("You're not a member of that agency.");
        const [status, subs, links] = await ctx.as((tx) => Promise.all([metaConnectionStatus(tx, agency_id), listSubAccounts(tx, agency_id), listAgencyMetaLinks(tx, agency_id)]));
        return {
          agencyConnected: Boolean(status),
          clients: subs.map((s) => {
            const link = links.find((l) => l.subAccountId === s.id) ?? null;
            const { state, note } = metaClientState(link, Boolean(status));
            return {
              subAccountId: s.id,
              name: s.name,
              state,
              note,
              adAccountId: link?.adAccountId ?? null,
              adAccountName: link?.accountName ?? null,
              connection: link?.tokenHint ? (link.tokenSource ?? "system_user") : "agency",
              appUrl: `${ctx.origin}/agency/${agency_id}/meta-ads?client=${s.id}`,
            };
          }),
        };
      },
      { readOnly: true },
    );
  }

  tool(
    "list_meta_ad_accounts",
    "The client account's linked Meta ad account and every ad account its Meta connection can see (id, name, currency, status). " +
      "refresh=true skips the cache and also returns the linked account's Pages and Instagram accounts, for assets newly added to the business portfolio " +
      "(with a Facebook Login connection, new assets must first be ticked in Meta Ads → Settings → Refresh accounts, choosing Edit settings on Facebook).",
    { ...subArg, refresh: z.boolean().default(false) },
    async ({ sub_account_id, refresh }) => {
      const a = await launcher(sub_account_id);
      const { link, client } = await connection(a.scope.subAccountId);
      const linked = { id: link.adAccountId, name: link.accountName, tokenSource: link.tokenSource ?? (link.tokenHint ? "system_user" : "agency") };
      if (!refresh) return { linked, accounts: await metaErrors(() => listAdAccounts(client)) };
      const r = await metaErrors(() => ctx.as((tx) => refreshMetaAssets(tx, a.scope.subAccountId, client)));
      return { linked, ...r };
    },
    { readOnly: true },
  );

  tool(
    "list_meta_pages",
    "Facebook Pages, Instagram accounts and pixels (datasets) the linked ad account can advertise with, plus the account's saved ad identity. Use the ids in create_meta_campaign.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await launcher(sub_account_id);
      const { link, client } = await connection(a.scope.subAccountId);
      const d = await metaErrors(() => launchBuilderData(client, link.adAccountId!));
      return { ...d, savedIdentity: { pageId: link.pageId, pageName: link.pageName, instagramUserId: link.instagramUserId, instagramUsername: link.instagramUsername } };
    },
    { readOnly: true },
  );

  tool(
    "search_meta_interests",
    "Search Meta detailed targeting (interests, behaviours, demographics) for the linked ad account. Pass results as adset.interests: {id, name, type}.",
    { ...subArg, q: z.string().min(2).max(100) },
    async ({ sub_account_id, q }) => {
      const a = await launcher(sub_account_id);
      const { link, client } = await connection(a.scope.subAccountId);
      return metaErrors(() => searchTargeting(client, link.adAccountId!, q));
    },
    { readOnly: true },
  );

  tool(
    "search_meta_locations",
    "Search countries, regions and cities for ad targeting. Countries go in adset.locations.countries (two-letter code), regions as {key, name}, cities as {key, name, radiusKm}.",
    { ...subArg, q: z.string().min(2).max(100) },
    async ({ sub_account_id, q }) => {
      const a = await launcher(sub_account_id);
      const { client } = await connection(a.scope.subAccountId);
      return metaErrors(() => searchLocations(client, q));
    },
    { readOnly: true },
  );

  tool("list_meta_campaigns", "Campaigns made with the launcher in this client account, newest first, with their status and Meta ids.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await viewer(sub_account_id);
    return (await ctx.as((tx) => listMetaLaunches(tx, a.scope.subAccountId))).map((l) => withUrl(a.scope.subAccountId, l));
  }, { readOnly: true });

  tool(
    "get_meta_campaign",
    "One launcher campaign: its settings, status, Meta ids, effective placements, Meta's error if any, and the live status and review notes from Meta.",
    { ...subArg, launch_id: z.uuid() },
    async ({ sub_account_id, launch_id }) => {
      const a = await viewer(sub_account_id);
      const l = await ctx.as((tx) => getMetaLaunch(tx, a.scope.subAccountId, launch_id));
      if (!l) throw new UserFacingError("That campaign wasn't found in this client account.");
      const live = l.ids.campaign
        ? await ctx.as(async (tx) => {
            const client = await metaClientFor(tx, a.scope.subAccountId).catch(() => null);
            return client ? metaLaunchLiveStatus(client, l).catch(() => null) : null;
          })
        : null;
      return { ...withUrl(a.scope.subAccountId, l), settings: l.payload, live };
    },
    { readOnly: true },
  );

  tool(
    "create_meta_campaign",
    "Create a Meta campaign with the same settings as the app's builder (docs/META_ADS.md): campaign, budget, adset (audience, placements), ad (media library path, texts, link, UTMs, Advantage+ creative). " +
      "It is saved, then created in Meta as campaign, ad set, creative and ad, all PAUSED: nothing spends until set_meta_campaign_active. identity defaults to the account's saved Page / Instagram. " +
      "Set create_in_meta=false to only save a draft the user can review in the app. Budget amounts are in the ad account's currency (not minor units).",
    {
      ...subArg,
      identity: metaLaunchInput.shape.identity.optional(),
      campaign: metaLaunchInput.shape.campaign,
      budget: metaLaunchInput.shape.budget,
      adset: metaLaunchInput.shape.adset,
      ad: metaLaunchInput.shape.ad,
      create_in_meta: z.boolean().default(true),
    },
    async ({ sub_account_id, identity, campaign, budget, adset, ad, create_in_meta }) => {
      const a = await launcher(sub_account_id);
      const sub = a.scope.subAccountId;
      const link = await ctx.as((tx) => getMetaLink(tx, sub));
      if (!link?.adAccountId) throw new UserFacingError("No Meta ad account is linked to this client account yet (Meta Ads → Settings).");
      const who = identity ?? { pageId: link.pageId ?? "", pageName: link.pageName ?? "", instagramUserId: link.instagramUserId, instagramUsername: link.instagramUsername };
      if (!who.pageId) throw new UserFacingError("Pass identity.pageId (list_meta_pages), or set the ad identity in Meta Ads → Settings.");
      const saved = await ctx.as((tx) => saveMetaLaunchDraft(tx, a.scope, { identity: who, campaign, budget, adset, ad }));
      if (saved.problems.length) return { ...withUrl(sub, saved.launch), problems: saved.problems, next: "Saved as a draft. Fix these and call create_meta_campaign again (or edit it in the app)." };
      if (!create_in_meta) return { ...withUrl(sub, saved.launch), next: "Saved as a draft. Call launch_meta_campaign to create it in Meta (paused)." };
      const l = await launchMetaCampaign(ctx.as, sub, saved.launch.id);
      return { ...withUrl(sub, l), next: next(l) };
    },
  );

  tool(
    "launch_meta_campaign",
    "Create a saved draft in Meta (PAUSED), or carry on after a failure or while Meta prepares a video. Safe to repeat: it continues from the first step without a Meta id and never duplicates objects.",
    { ...subArg, launch_id: z.uuid() },
    async ({ sub_account_id, launch_id }) => {
      const a = await launcher(sub_account_id);
      const l = await launchMetaCampaign(ctx.as, a.scope.subAccountId, launch_id);
      return { ...withUrl(a.scope.subAccountId, l), next: next(l) };
    },
  );

  tool(
    "set_meta_campaign_active",
    "Activate (active=true: ad, ad set and campaign go ACTIVE, Meta reviews the ad, then it SPENDS the budget) or pause (active=false) a launcher campaign. Always ask the user before activating.",
    { ...subArg, launch_id: z.uuid(), active: z.boolean() },
    async ({ sub_account_id, launch_id, active }) => {
      const a = await launcher(sub_account_id);
      const l = await setMetaLaunchActive(ctx.as, a.scope.subAccountId, launch_id, active);
      return withUrl(a.scope.subAccountId, l);
    },
    { destructive: true },
  );
}
