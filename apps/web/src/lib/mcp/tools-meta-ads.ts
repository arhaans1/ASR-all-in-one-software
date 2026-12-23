import "server-only";
import {
  adsManagerUrl,
  AdsError,
  agencyMetaAdsSummary,
  agencyMetaClient,
  assertClientMeta,
  checkPlacementsWithMeta,
  deleteMetaLaunchDraft,
  linkVisibleMetaAdAccount,
  listCustomConversions,
  pickableMetaAdAccounts,
  removeMetaAdAccount,
  saveMetaIdentity,
  updateMetaAdAccountSettings,
  getAgencyAccess,
  getMetaLaunch,
  getMetaLink,
  launchBuilderData,
  launchMetaCampaign,
  listAdAccounts,
  listAgencyMetaAdAccounts,
  listAgencyMetaLinks,
  listMetaAdAccounts,
  listMetaLaunches,
  listSubAccounts,
  metaAccountClient,
  metaClientForAdAccount,
  metaClientState,
  metaConnectionStatus,
  metaLaunchLiveStatus,
  requireMetaAdAccount,
  refreshMetaAssets,
  saveMetaLaunchDraft,
  searchLocations,
  searchTargeting,
  selectionFrom,
  setMetaLaunchActive,
  UserFacingError,
  visibleModules,
  type LaunchView,
  type MetaAccountSource,
} from "@asr/core";
import { metaLaunchInput } from "@asr/core/meta-ads-launch-spec";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";
import { metaManageTools } from "./tools-meta-manage";

/** Optional on every Meta Ads tool: which linked ad account (act_… or digits); the first linked one when left out. */
export const adAccountArg = {
  ad_account_id: z.string().max(40).optional().describe("A linked ad account (act_… id from list_meta_ad_accounts). Leave out for the first linked one."),
};

/**
 * The Meta Ads launcher for AI tools (docs/META_ADS.md "MCP tools"): look up the linked ad accounts, their Pages,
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
  /**
   * Meta Ads → Settings, as in the app: on a self-managed account its admins (or the agency's Meta people); on an account
   * the agency manages, only the agency's owners and people with "Connect Meta and link ad accounts" (app.can_client_meta).
   */
  const settingsAdmin = async (subAccountId?: string) => {
    const a = await viewer(subAccountId);
    await ctx.as((tx) => assertClientMeta(tx, a.scope.subAccountId));
    return a;
  };
  /** The connections this person may link ad accounts with: the account's own, and (for agency members) the agency's. */
  const AGENCY_LEVELS = ["platform_admin", "agency_owner", "agency_staff"];
  const linkClients = (subAccountId: string, a: { level: string; scope: { agencyId: string } }) =>
    ctx.as(async (tx) => {
      const link = await getMetaLink(tx, subAccountId);
      const [client, agency] = await Promise.all([link?.tokenHint ? metaAccountClient(tx, subAccountId, "client") : null, AGENCY_LEVELS.includes(a.level) ? agencyMetaClient(tx, a.scope.agencyId) : null]);
      if (!client && !agency) throw new UserFacingError(link?.tokenHint ? "Couldn't use the saved Meta token." : "Connect this account's own Meta in the app (Meta Ads → Settings), or ask the agency to link the ad account.");
      return { client, agency };
    });
  /** One linked ad account (the first when none is asked for) and a Meta client with the connection it was linked with. */
  const connection = (subAccountId: string, adAccountId?: string) =>
    ctx.as(async (tx) => {
      const link = await getMetaLink(tx, subAccountId);
      const account = requireMetaAdAccount(await listMetaAdAccounts(tx, subAccountId), adAccountId);
      const client = await metaAccountClient(tx, subAccountId, account.source);
      if (!client) throw new UserFacingError(`Meta isn't connected for ${account.accountName ?? account.adAccountId}.`);
      return { link, account, client };
    });
  const linkedView = (a: { adAccountId: string; accountName: string | null; currency: string | null; source: string }, link: { tokenSource: string | null; tokenHint: string | null } | null) => ({
    id: a.adAccountId,
    name: a.accountName,
    currency: a.currency,
    connection: a.source === "client" ? (link?.tokenSource ?? "system_user") : "agency",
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
      "An agency's client accounts with their Meta Ads status (linked, not_linked or token_issue) and every linked ad account with the connection it uses " +
        "(the agency's system user or the client's own). Agency members only. Then call get_meta_ads_report with a client's sub_account_id.",
      { agency_id: z.uuid() },
      async ({ agency_id }) => {
        if (!(await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agency_id)))) throw new UserFacingError("You're not a member of that agency.");
        const [status, subs, links, accounts] = await ctx.as((tx) =>
          Promise.all([metaConnectionStatus(tx, agency_id), listSubAccounts(tx, agency_id), listAgencyMetaLinks(tx, agency_id), listAgencyMetaAdAccounts(tx, agency_id)]),
        );
        return {
          agencyConnected: Boolean(status),
          clients: subs.map((s) => {
            const link = links.find((l) => l.subAccountId === s.id) ?? null;
            const mine = accounts.filter((a) => a.subAccountId === s.id);
            const { state, note } = metaClientState(link, Boolean(status), new Date(), mine);
            return {
              subAccountId: s.id,
              name: s.name,
              state,
              note,
              adAccounts: mine.map((a) => linkedView(a, link)),
              appUrl: `${ctx.origin}/agency/${agency_id}/meta-ads?client=${s.id}`,
            };
          }),
        };
      },
      { readOnly: true },
    );

    tool(
      "get_meta_agency_summary",
      "Every client account's Meta spend and results for a date range (all its linked ad accounts, one line per currency: amounts in different currencies are never added) " +
        "next to the leads, sales and revenue recorded in the app, with ROAS from real orders (revenue ÷ spend in the orders' currency). Agency members only; " +
        "only client accounts where the person has Meta Ads are included. Ad accounts Meta refused are listed in errors. Use get_meta_ads_report for one client's campaigns.",
      { agency_id: z.uuid(), range: z.enum(["today", "yesterday", "this_week", "last_7d", "last_14d", "this_month", "last_month", "last_30d", "last_90d", "last_365d", "maximum"]).default("last_7d") },
      async ({ agency_id, range }) => {
        if (!(await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agency_id)))) throw new UserFacingError("You're not a member of that agency.");
        const s = await agencyMetaAdsSummary((fn) => ctx.as(fn), agency_id, selectionFrom({ range }));
        const money = (minor: number) => minor / 100;
        return {
          range: s.range,
          meta: s.meta,
          app: { ...s.app, byCurrency: s.app.byCurrency.map((a) => ({ ...a, revenue: money(a.revenue), revenueFromAds: money(a.revenueFromAds) })) },
          clients: s.clients.map((c) => ({
            subAccountId: c.subAccountId,
            name: c.name,
            state: c.state,
            adAccounts: c.accounts.map((a) => a.name),
            meta: c.meta,
            errors: c.errors,
            app: { ...c.app, revenue: money(c.app.revenue), revenueFromAds: money(c.app.revenueFromAds) },
            costPerLeadFromAds: c.costPerLeadFromAds,
            roasFromAds: c.roasFromAds,
            roas: c.roas,
            appUrl: `${ctx.origin}/agency/${agency_id}/meta-ads?client=${c.subAccountId}&range=${range}`,
          })),
          unlinked: s.unlinked,
          appUrl: `${ctx.origin}/agency/${agency_id}/meta-ads?client=all&range=${range}`,
          note: "Revenue amounts are in major units (rupees). Meta spend is in each ad account's currency.",
        };
      },
      { readOnly: true },
    );
  }

  tool(
    "list_meta_ad_accounts",
    "Every Meta ad account linked to the client account (id, name, currency, connection: the agency's or the client's own), and every ad account those connections can see. " +
      "Pass a linked id as ad_account_id to the other Meta Ads tools. refresh=true skips the cache and also returns the Pages and Instagram accounts of one linked account (ad_account_id, else the first), " +
      "for assets newly added to the business portfolio (with a Facebook Login connection, new assets must first be ticked in Meta Ads → Settings → Refresh accounts, choosing Edit settings on Facebook).",
    { ...subArg, ...adAccountArg, refresh: z.boolean().default(false) },
    async ({ sub_account_id, ad_account_id, refresh }) => {
      const a = await launcher(sub_account_id);
      const sub = a.scope.subAccountId;
      const { link, account, client } = await connection(sub, ad_account_id);
      const linked = (await ctx.as((tx) => listMetaAdAccounts(tx, sub))).map((x) => linkedView(x, link));
      if (!refresh) return { linked, accounts: await metaErrors(() => listAdAccounts(client)) };
      const r = await metaErrors(() => ctx.as((tx) => refreshMetaAssets(tx, sub, client, account.id)));
      return { linked, assetsFor: account.adAccountId, ...r };
    },
    { readOnly: true },
  );

  tool(
    "list_meta_pages",
    "Facebook Pages, Instagram accounts and pixels (datasets) a linked ad account (ad_account_id, else the first) can advertise with, plus its saved ad identity. Use the ids in create_meta_campaign with the same ad_account_id.",
    { ...subArg, ...adAccountArg },
    async ({ sub_account_id, ad_account_id }) => {
      const a = await launcher(sub_account_id);
      const { account, client } = await connection(a.scope.subAccountId, ad_account_id);
      const d = await metaErrors(() => launchBuilderData(client, account.adAccountId));
      return { ...d, savedIdentity: { pageId: account.pageId, pageName: account.pageName, instagramUserId: account.instagramUserId, instagramUsername: account.instagramUsername } };
    },
    { readOnly: true },
  );

  tool(
    "search_meta_interests",
    "Search Meta detailed targeting (interests, behaviours, demographics) for a linked ad account. Pass results as adset.interests: {id, name, type}.",
    { ...subArg, ...adAccountArg, q: z.string().min(2).max(100) },
    async ({ sub_account_id, ad_account_id, q }) => {
      const a = await launcher(sub_account_id);
      const { account, client } = await connection(a.scope.subAccountId, ad_account_id);
      return metaErrors(() => searchTargeting(client, account.adAccountId, q));
    },
    { readOnly: true },
  );

  tool(
    "search_meta_locations",
    "Search countries, regions and cities for ad targeting. Countries go in adset.locations.countries (two-letter code), regions as {key, name}, cities as {key, name, radiusKm}.",
    { ...subArg, ...adAccountArg, q: z.string().min(2).max(100) },
    async ({ sub_account_id, ad_account_id, q }) => {
      const a = await launcher(sub_account_id);
      const { client } = await connection(a.scope.subAccountId, ad_account_id);
      return metaErrors(() => searchLocations(client, q));
    },
    { readOnly: true },
  );

  tool(
    "check_meta_placements",
    "Ask Meta which placements it would use for these campaign and ad set settings (the builder's \"Check placements with Meta\"), before create_meta_campaign. " +
      "Returns the manually chosen positions Meta wouldn't use for this objective and goal (unavailable) and Meta's recommendations. Creates nothing. " +
      "checked=false means Meta couldn't answer (or the settings aren't complete yet); placements are then checked again when the campaign is created.",
    {
      ...subArg,
      ...adAccountArg,
      identity: metaLaunchInput.shape.identity.optional(),
      campaign: metaLaunchInput.shape.campaign,
      budget: metaLaunchInput.shape.budget,
      adset: metaLaunchInput.shape.adset,
      ad: metaLaunchInput.shape.ad,
    },
    async ({ sub_account_id, ad_account_id, identity, campaign, budget, adset, ad }) => {
      const a = await launcher(sub_account_id);
      const { account, client } = await connection(a.scope.subAccountId, ad_account_id);
      const who = identity ?? { pageId: account.pageId ?? "", pageName: account.pageName ?? "", instagramUserId: account.instagramUserId, instagramUsername: account.instagramUsername };
      const result = await checkPlacementsWithMeta(client, account.adAccountId, { identity: who, campaign, budget, adset, ad });
      return result ? { checked: true, ...result } : { checked: false, unavailable: [], recommendations: [] };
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
            const client = await metaClientForAdAccount(tx, a.scope.subAccountId, l.adAccountId).catch(() => null);
            return client ? metaLaunchLiveStatus(client, l).catch(() => null) : null;
          })
        : null;
      return { ...withUrl(a.scope.subAccountId, l), settings: l.payload, live };
    },
    { readOnly: true },
  );

  tool(
    "create_meta_campaign",
    "Create a Meta campaign with the same settings as the app's builder (docs/META_ADS.md): campaign, budget, adset (audience, placements), ad (Library file path, texts, link, UTMs, Advantage+ creative). The link also carries the campaign, ad set and ad ids and names, placement and site source (the keys the contact's Tracking details store) unless ad.utm.ids is false. " +
      "It is saved, then created in Meta as campaign, ad set, creative and ad, all PAUSED: nothing spends until set_meta_campaign_active. ad_account_id picks the linked ad account (else the first); " +
      "identity defaults to that account's saved Page / Instagram, and pixels and Pages must be that account's (list_meta_pages with the same ad_account_id). " +
      "Set create_in_meta=false to only save a draft the user can review in the app. Budget amounts are in the ad account's currency (not minor units).",
    {
      ...subArg,
      ...adAccountArg,
      identity: metaLaunchInput.shape.identity.optional(),
      campaign: metaLaunchInput.shape.campaign,
      budget: metaLaunchInput.shape.budget,
      adset: metaLaunchInput.shape.adset,
      ad: metaLaunchInput.shape.ad,
      create_in_meta: z.boolean().default(true),
    },
    async ({ sub_account_id, ad_account_id, identity, campaign, budget, adset, ad, create_in_meta }) => {
      const a = await launcher(sub_account_id);
      const sub = a.scope.subAccountId;
      const account = requireMetaAdAccount(await ctx.as((tx) => listMetaAdAccounts(tx, sub)), ad_account_id);
      const who = identity ?? { pageId: account.pageId ?? "", pageName: account.pageName ?? "", instagramUserId: account.instagramUserId, instagramUsername: account.instagramUsername };
      if (!who.pageId) throw new UserFacingError("Pass identity.pageId (list_meta_pages), or set the ad identity in Meta Ads → Settings.");
      const saved = await ctx.as((tx) => saveMetaLaunchDraft(tx, a.scope, { identity: who, campaign, budget, adset, ad }, null, account.adAccountId));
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

  // ── Meta Ads → Settings (admins) and deleting drafts ──
  tool(
    "list_linkable_meta_ad_accounts",
    "Ad accounts that can be linked to this client account (admins): the ones the account's own Meta connection sees (source client) and, for agency members, the agency's (source agency), each with linked true when it already is. Link one with link_meta_ad_account.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await settingsAdmin(sub_account_id);
      const sub = a.scope.subAccountId;
      const clients = await linkClients(sub, a);
      const [pickable, linked] = await Promise.all([metaErrors(() => pickableMetaAdAccounts(clients, true)), ctx.as((tx) => listMetaAdAccounts(tx, sub))]);
      return pickable.map((p) => ({ id: p.id, name: p.name, currency: p.currency, business: p.business, source: p.source, linked: linked.some((l) => l.adAccountId === p.id) }));
    },
    { readOnly: true },
  );

  tool(
    "link_meta_ad_account",
    "Link one more Meta ad account to this client account (admins): ad_account_id and source from list_linkable_meta_ad_accounts. The connection must see it. Reports and the launcher can then use it.",
    { ...subArg, ad_account_id: z.string().min(1).max(40), source: z.enum(["client", "agency"]) },
    async ({ sub_account_id, ad_account_id, source }) => {
      const a = await settingsAdmin(sub_account_id);
      const sub = a.scope.subAccountId;
      if (source === "agency" && !AGENCY_LEVELS.includes(a.level)) throw new UserFacingError("Only your agency can link ad accounts with its Meta connection.");
      await metaErrors(() =>
        ctx.as(async (tx) => {
          const client = source === "client" ? ((await getMetaLink(tx, sub))?.tokenHint ? await metaAccountClient(tx, sub, "client") : null) : await agencyMetaClient(tx, a.scope.agencyId);
          return linkVisibleMetaAdAccount(tx, a.scope, { adAccountId: ad_account_id, source: source as MetaAccountSource }, client);
        }),
      );
      const link = await ctx.as((tx) => getMetaLink(tx, sub));
      return { linked: (await ctx.as((tx) => listMetaAdAccounts(tx, sub))).map((x) => linkedView(x, link)) };
    },
  );

  tool(
    "unlink_meta_ad_account",
    "Unlink a Meta ad account from this client account (admins; ad_account_id from list_meta_ad_accounts). Nothing changes in Meta, and campaigns made with the launcher stay listed. Ask the user first.",
    { ...subArg, ad_account_id: z.string().min(1).max(40) },
    async ({ sub_account_id, ad_account_id }) => {
      const a = await settingsAdmin(sub_account_id);
      const sub = a.scope.subAccountId;
      await ctx.as(async (tx) => {
        const account = requireMetaAdAccount(await listMetaAdAccounts(tx, sub), ad_account_id);
        await removeMetaAdAccount(tx, sub, account.id);
      });
      return { unlinked: ad_account_id };
    },
    { destructive: true },
  );

  tool(
    "list_meta_custom_conversions",
    "Custom conversions of a linked ad account (admins; ad_account_id, else the first), to count as results: pass them as cc:<id> in update_meta_ad_account_settings result_events.",
    { ...subArg, ...adAccountArg },
    async ({ sub_account_id, ad_account_id }) => {
      const a = await settingsAdmin(sub_account_id);
      const { account, client } = await connection(a.scope.subAccountId, ad_account_id);
      const list = await metaErrors(() => listCustomConversions(client, account.adAccountId));
      return list.map((c) => ({ id: c.id, name: c.name, event: c.event, resultEvent: `cc:${c.id}` }));
    },
    { readOnly: true },
  );

  tool(
    "update_meta_ad_account_settings",
    "What counts as a result for one linked ad account in reports (admins): result_type auto, purchase (sales) or schedule (appointments); for sales and appointments, result_events lists standard (the standard event) and/or cc:<id> custom conversions (list_meta_custom_conversions); campaign_filter only counts campaigns whose name contains it (\"\" for all). Only what you pass changes.",
    {
      ...subArg,
      ...adAccountArg,
      result_type: z.enum(["auto", "purchase", "schedule"]).optional(),
      result_events: z.array(z.string().regex(/^(standard|cc:\d{1,30})$/)).max(30).optional(),
      campaign_filter: z.string().max(200).optional(),
    },
    async ({ sub_account_id, ad_account_id, result_type, result_events, campaign_filter }) => {
      const a = await settingsAdmin(sub_account_id);
      const sub = a.scope.subAccountId;
      if ([result_type, result_events, campaign_filter].every((v) => v === undefined)) throw new UserFacingError("Pass at least one setting to change.");
      return ctx.as(async (tx) => {
        const account = requireMetaAdAccount(await listMetaAdAccounts(tx, sub), ad_account_id);
        const next = {
          resultType: result_type ?? ((["auto", "purchase", "schedule"] as const).find((t) => t === account.resultType) ?? "auto"),
          resultEvents: result_events ?? account.resultEvents,
          campaignFilter: campaign_filter ?? account.campaignFilter ?? "",
        };
        await updateMetaAdAccountSettings(tx, sub, account.id, next);
        return { adAccountId: account.adAccountId, ...next };
      });
    },
  );

  tool(
    "set_meta_ad_identity",
    "The Facebook Page (and optionally Instagram account) a linked ad account's ads run as by default (admins): page_id and instagram_user_id from list_meta_pages with the same ad_account_id; leave instagram_user_id out to run on Facebook only.",
    { ...subArg, ...adAccountArg, page_id: z.string().regex(/^\d{1,30}$/), instagram_user_id: z.string().regex(/^\d{1,30}$/).nullable().optional() },
    async ({ sub_account_id, ad_account_id, page_id, instagram_user_id }) => {
      const a = await settingsAdmin(sub_account_id);
      const sub = a.scope.subAccountId;
      const { account, client } = await connection(sub, ad_account_id);
      const d = await metaErrors(() => launchBuilderData(client, account.adAccountId));
      const page = d.pages.find((p) => p.id === page_id);
      if (!page) throw new UserFacingError(`That Page isn't one this ad account can advertise as. Pages: ${d.pages.map((p) => `${p.name} (${p.id})`).join(", ") || "none"}.`);
      const ig = instagram_user_id ? (d.instagram.find((i) => i.id === instagram_user_id) ?? (page.instagram?.id === instagram_user_id ? page.instagram : null)) : null;
      if (instagram_user_id && !ig) throw new UserFacingError("That Instagram account isn't one this ad account can advertise as (list_meta_pages).");
      await ctx.as((tx) => saveMetaIdentity(tx, sub, { pageId: page.id, pageName: page.name, instagramUserId: ig?.id ?? null, instagramUsername: ig?.username ?? null }, account.adAccountId));
      return { adAccountId: account.adAccountId, page: { id: page.id, name: page.name }, instagram: ig ? { id: ig.id, username: ig.username } : null };
    },
  );

  tool(
    "delete_meta_campaign_draft",
    "Delete a launcher campaign that is still only a draft (never created in Meta; launch_id from list_meta_campaigns). Campaigns already in Meta are paused instead (set_meta_campaign_active). Ask the user first.",
    { ...subArg, launch_id: z.uuid() },
    async ({ sub_account_id, launch_id }) => {
      const a = await launcher(sub_account_id);
      await ctx.as((tx) => deleteMetaLaunchDraft(tx, a.scope.subAccountId, launch_id));
      return { deleted: true };
    },
    { destructive: true },
  );

  metaManageTools(tool, ctx, { viewer, launcher, metaErrors });
}
