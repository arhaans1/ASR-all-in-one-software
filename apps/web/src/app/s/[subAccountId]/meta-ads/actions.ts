"use server";

import {
  agencyMetaClient,
  assertClientMeta,
  checkPlacementsWithMeta,
  deleteMetaLaunchDraft,
  getMetaLink,
  launchBuilderData,
  launchMetaCampaign,
  linkVisibleMetaAdAccount,
  listCustomConversions,
  listMedia,
  listMetaAdAccounts,
  metaAccountClient,
  pickableMetaAdAccounts,
  refreshMetaAssets,
  removeClientMetaToken,
  removeMetaAdAccount,
  requireMetaAdAccount,
  saveClientMetaToken,
  saveMetaIdentity,
  saveMetaLaunchDraft,
  searchLocations,
  searchTargeting,
  setMetaLaunchActive,
  updateMetaAdAccountSettings,
  UserFacingError,
  type CustomConversion,
  type LaunchBuilderData,
  type LaunchRun,
  type LaunchView,
  type LocationOption,
  type MediaItem,
  type MetaAccountSource,
  type MetaAssetRefresh,
  type MetaLaunchInput,
  type PickableAdAccount,
  type TargetingOption,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { revalidatePath } from "next/cache";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const path = (sub: string) => `/s/${sub}/meta-ads`;
const AGENCY_LEVELS = ["platform_admin", "agency_owner", "agency_staff"];

/**
 * Meta Ads → Settings (the account's Meta connection, linked ad accounts and their settings): on a self-managed account
 * its admins or the agency's Meta people; on an account the agency manages, only the agency's owners and people with
 * "Connect Meta and link ad accounts" (app.can_client_meta, the same rule as RLS; docs/META_ADS.md "Managed accounts").
 */
async function requireAdmin(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "meta_ads");
  await asUser((tx) => assertClientMeta(tx, subAccountId));
  return ctx;
}

export async function saveClientTokenAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireAdmin(subAccountId);
    const n = await asUser((tx) => saveClientMetaToken(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formText(form, "token")));
    revalidatePath(path(subAccountId));
    return { message: `Connected. Meta shows ${n} ad account${n === 1 ? "" : "s"} for this token; add the ones to show below.` };
  });
}

export async function removeClientTokenAction(subAccountId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireAdmin(subAccountId);
    await asUser((tx) => removeClientMetaToken(tx, subAccountId));
    revalidatePath(path(subAccountId));
  });
}

/** The connections this person may link ad accounts with: the account's own, and (for agency members) the agency's. */
async function pickClients(tx: UserTx, subAccountId: string, ctx: { level: string; agency: { id: string } }) {
  const link = await getMetaLink(tx, subAccountId);
  const [client, agency] = await Promise.all([
    link?.tokenHint ? metaAccountClient(tx, subAccountId, "client") : null,
    AGENCY_LEVELS.includes(ctx.level) ? agencyMetaClient(tx, ctx.agency.id) : null,
  ]);
  if (!client && !agency) throw new UserFacingError(link?.tokenHint ? "Couldn't use the saved token." : "Connect your own Meta token, or ask your agency to link your ad account.");
  return { client, agency };
}

/** Ad accounts this person may link: the account's own connection's, and (for agency members) the agency's. */
export async function adAccountsAction(subAccountId: string): Promise<DataResult<PickableAdAccount[]>> {
  return runDataAction(async () => {
    const ctx = await requireAdmin(subAccountId);
    return asUser(async (tx) => pickableMetaAdAccounts(await pickClients(tx, subAccountId, ctx), true));
  });
}

/**
 * "Refresh accounts" for system-user and agency tokens (Facebook Login re-opens its picker instead): the ad accounts
 * the connections see now, and the Pages and Instagram accounts of the chosen linked ad account, skipping the cache.
 */
export async function refreshMetaAssetsAction(subAccountId: string, accountRowId: string | null): Promise<DataResult<MetaAssetRefresh & { pickable: PickableAdAccount[] }>> {
  return runDataAction(async () => {
    const ctx = await requireAdmin(subAccountId);
    const r = await asUser(async (tx) => {
      const clients = await pickClients(tx, subAccountId, ctx);
      const pickable = await pickableMetaAdAccounts(clients, true);
      const linked = await listMetaAdAccounts(tx, subAccountId);
      const chosen = linked.length ? requireMetaAdAccount(linked, accountRowId) : null;
      const client = chosen ? await metaAccountClient(tx, subAccountId, chosen.source) : (clients.client ?? clients.agency);
      if (!client) return { accounts: pickable, linkedVisible: chosen ? false : null, pages: [], instagram: [], pickable };
      return { ...(await refreshMetaAssets(tx, subAccountId, client, chosen?.id)), pickable };
    });
    revalidatePath(path(subAccountId));
    return r;
  });
}

/** Custom conversions of one linked ad account (read with the connection it was linked with). */
export async function customConversionsAction(subAccountId: string, accountRowId: string): Promise<DataResult<CustomConversion[]>> {
  return runDataAction(async () => {
    await requireAdmin(subAccountId);
    return asUser(async (tx) => {
      const account = requireMetaAdAccount(await listMetaAdAccounts(tx, subAccountId), accountRowId);
      const client = await metaAccountClient(tx, subAccountId, account.source);
      if (!client) return [];
      return listCustomConversions(client, account.adAccountId);
    });
  });
}

/** "Add ad account": links one more (the connection must see it). Agency members may link with the agency's connection. */
export async function linkAdAccountAction(subAccountId: string, input: { adAccountId: string; source: MetaAccountSource }): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const ctx = await requireAdmin(subAccountId);
    if (input.source === "agency" && !AGENCY_LEVELS.includes(ctx.level)) throw new UserFacingError("Only your agency can link ad accounts with its Meta connection.");
    const id = await asUser(async (tx) => {
      const client = input.source === "client" ? ((await getMetaLink(tx, subAccountId))?.tokenHint ? await metaAccountClient(tx, subAccountId, "client") : null) : await agencyMetaClient(tx, ctx.agency.id);
      return linkVisibleMetaAdAccount(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, input, client);
    });
    revalidatePath(path(subAccountId));
    return id;
  });
}

export async function saveAccountSettingsAction(
  subAccountId: string,
  accountRowId: string,
  data: { resultType: "auto" | "purchase" | "schedule"; resultEvents: string[]; campaignFilter: string },
): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAdmin(subAccountId);
    await asUser((tx) => updateMetaAdAccountSettings(tx, subAccountId, accountRowId, data));
    revalidatePath(path(subAccountId));
    return null;
  });
}

export async function unlinkAdAccountAction(subAccountId: string, accountRowId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAdmin(subAccountId);
    await asUser((tx) => removeMetaAdAccount(tx, subAccountId, accountRowId));
    revalidatePath(path(subAccountId));
    return null;
  });
}

// ── Launcher (docs/META_ADS.md "Launcher") ──────────────────────────────────────────────────────────────────────

const launchPath = (sub: string) => `/s/${sub}/meta-ads?tab=campaigns`;
const runAsUser: LaunchRun = (fn) => asUser((tx) => fn(tx));

async function requireLauncher(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "meta_ads");
  if (ctx.level !== "platform_admin" && !ctx.permissions.includes("meta_ads.launch")) throw new UserFacingError("You don't have permission to create Meta campaigns here.");
  return ctx;
}

/** The linked ad account to work in (the first when none is asked for) and a Meta client with its connection. */
async function launcherClient(subAccountId: string, adAccountId?: string | null) {
  return asUser(async (tx) => {
    const accounts = await listMetaAdAccounts(tx, subAccountId);
    if (!accounts.length) throw new UserFacingError("Link this account's Meta ad account first (Meta Ads → Settings).");
    const account = requireMetaAdAccount(accounts, adAccountId);
    const client = await metaAccountClient(tx, subAccountId, account.source);
    if (!client) throw new UserFacingError("Meta isn't connected for this ad account. Check Meta Ads → Settings.");
    return { account, accounts, client };
  });
}

export type BuilderData = LaunchBuilderData & {
  media: MediaItem[];
  /** The ad account these Pages, Instagram accounts and pixels belong to, and every linked one to switch to. */
  adAccountId: string;
  adAccounts: { adAccountId: string; name: string; currency: string | null }[];
  identity: { pageId: string | null; pageName: string | null; instagramUserId: string | null; instagramUsername: string | null };
};

/** Everything the builder offers: the ad account, its Pages / Instagram accounts / pixels, and the media library. */
export async function builderDataAction(subAccountId: string, adAccountId?: string | null): Promise<DataResult<BuilderData>> {
  return runDataAction(async () => {
    await requireLauncher(subAccountId);
    const { account, accounts, client } = await launcherClient(subAccountId, adAccountId);
    const [data, media] = await Promise.all([launchBuilderData(client, account.adAccountId), asUser((tx) => listMedia(tx, subAccountId, { kind: "all" }))]);
    return {
      ...data,
      media: media.filter((m) => m.mime.startsWith("video/") || (m.mime.startsWith("image/") && m.mime !== "image/gif")),
      adAccountId: account.adAccountId,
      adAccounts: accounts.map((a) => ({ adAccountId: a.adAccountId, name: a.accountName ?? a.adAccountId, currency: a.currency })),
      identity: { pageId: account.pageId, pageName: account.pageName, instagramUserId: account.instagramUserId, instagramUsername: account.instagramUsername },
    };
  });
}

export async function searchTargetingAction(subAccountId: string, q: string, adAccountId?: string | null): Promise<DataResult<TargetingOption[]>> {
  return runDataAction(async () => {
    await requireLauncher(subAccountId);
    const { account, client } = await launcherClient(subAccountId, adAccountId);
    return searchTargeting(client, account.adAccountId, q);
  });
}

export async function searchLocationsAction(subAccountId: string, q: string, adAccountId?: string | null): Promise<DataResult<LocationOption[]>> {
  return runDataAction(async () => {
    await requireLauncher(subAccountId);
    const { client } = await launcherClient(subAccountId, adAccountId);
    return searchLocations(client, q);
  });
}

export async function checkPlacementsAction(subAccountId: string, input: MetaLaunchInput, adAccountId?: string | null): Promise<DataResult<{ unavailable: string[]; recommendations: string[] } | null>> {
  return runDataAction(async () => {
    await requireLauncher(subAccountId);
    const { account, client } = await launcherClient(subAccountId, adAccountId);
    return checkPlacementsWithMeta(client, account.adAccountId, input);
  });
}

export async function saveLaunchDraftAction(subAccountId: string, input: MetaLaunchInput, id: string | null, adAccountId?: string | null): Promise<DataResult<{ id: string; problems: string[] }>> {
  return runDataAction(async () => {
    const ctx = await requireLauncher(subAccountId);
    const r = await asUser((tx) => saveMetaLaunchDraft(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, input, id, adAccountId));
    revalidatePath(launchPath(subAccountId));
    return { id: r.launch.id, problems: r.problems };
  });
}

/** Creates (or carries on creating) the campaign in Meta, PAUSED. */
export async function launchAction(subAccountId: string, id: string): Promise<DataResult<LaunchView>> {
  return runDataAction(async () => {
    await requireLauncher(subAccountId);
    const r = await launchMetaCampaign(runAsUser, subAccountId, id);
    revalidatePath(launchPath(subAccountId));
    return r;
  });
}

export async function setLaunchActiveAction(subAccountId: string, id: string, active: boolean): Promise<DataResult<LaunchView>> {
  return runDataAction(async () => {
    await requireLauncher(subAccountId);
    const r = await setMetaLaunchActive(runAsUser, subAccountId, id, active);
    revalidatePath(launchPath(subAccountId));
    return r;
  });
}

export async function deleteLaunchAction(subAccountId: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireLauncher(subAccountId);
    await asUser((tx) => deleteMetaLaunchDraft(tx, subAccountId, id));
    revalidatePath(launchPath(subAccountId));
    return null;
  });
}

/** Pages and Instagram accounts a linked ad account can advertise as (Settings → Ad identity). */
export async function identityOptionsAction(subAccountId: string, adAccountId?: string | null): Promise<DataResult<Pick<LaunchBuilderData, "pages" | "instagram">>> {
  return runDataAction(async () => {
    await requireAdmin(subAccountId);
    const { account, client } = await launcherClient(subAccountId, adAccountId);
    const d = await launchBuilderData(client, account.adAccountId);
    return { pages: d.pages, instagram: d.instagram };
  });
}

export async function saveIdentityAction(
  subAccountId: string,
  data: { pageId: string; pageName: string; instagramUserId: string | null; instagramUsername: string | null },
  adAccountId?: string | null,
): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAdmin(subAccountId);
    await asUser((tx) => saveMetaIdentity(tx, subAccountId, data, adAccountId));
    revalidatePath(path(subAccountId));
    return null;
  });
}
