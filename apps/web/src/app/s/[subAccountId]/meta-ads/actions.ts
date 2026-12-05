"use server";

import {
  agencyMetaClient,
  canManage,
  checkPlacementsWithMeta,
  deleteMetaLaunchDraft,
  launchBuilderData,
  refreshMetaAssets,
  launchMetaCampaign,
  listMedia,
  saveMetaIdentity,
  saveMetaLaunchDraft,
  searchLocations,
  searchTargeting,
  setMetaLaunchActive,
  type LaunchBuilderData,
  type MetaAssetRefresh,
  type LaunchRun,
  type LaunchView,
  type LocationOption,
  type MediaItem,
  type MetaLaunchInput,
  type TargetingOption,
  getMetaLink,
  listAdAccounts,
  listCustomConversions,
  metaClientFor,
  removeClientMetaToken,
  removeMetaLink,
  saveClientMetaToken,
  saveMetaLink,
  UserFacingError,
  type AdAccountSummary,
  type CustomConversion,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const path = (sub: string) => `/s/${sub}/meta-ads`;
const AGENCY_LEVELS = ["platform_admin", "agency_owner", "agency_staff"];

async function requireAdmin(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "meta_ads");
  if (!canManage(ctx.level)) throw new UserFacingError("Only admins can change the Meta Ads settings.");
  return ctx;
}

export async function saveClientTokenAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireAdmin(subAccountId);
    const n = await asUser((tx) => saveClientMetaToken(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formText(form, "token")));
    revalidatePath(path(subAccountId));
    return { message: `Connected. Meta shows ${n} ad account${n === 1 ? "" : "s"} for this token; pick one below.` };
  });
}

export async function removeClientTokenAction(subAccountId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireAdmin(subAccountId);
    await asUser((tx) => removeClientMetaToken(tx, subAccountId));
    revalidatePath(path(subAccountId));
  });
}

/** Ad accounts this person may pick from: the account's own token, or (for agency members) the agency's. */
export async function adAccountsAction(subAccountId: string): Promise<DataResult<AdAccountSummary[]>> {
  return runDataAction(async () => {
    const ctx = await requireAdmin(subAccountId);
    return asUser(async (tx) => {
      const link = await getMetaLink(tx, subAccountId);
      const client = link?.tokenHint ? await metaClientFor(tx, subAccountId) : AGENCY_LEVELS.includes(ctx.level) ? await agencyMetaClient(tx, ctx.agency.id) : null;
      if (!client) throw new UserFacingError(link?.tokenHint ? "Couldn't use the saved token." : "Connect your own Meta token, or ask your agency to link your ad account.");
      return listAdAccounts(client, true);
    });
  });
}

/**
 * "Refresh accounts" for system-user and agency tokens (Facebook Login re-opens its picker instead): the ad accounts,
 * Pages and Instagram accounts the connection sees now, skipping the cache.
 */
export async function refreshMetaAssetsAction(subAccountId: string): Promise<DataResult<MetaAssetRefresh>> {
  return runDataAction(async () => {
    const ctx = await requireAdmin(subAccountId);
    const r = await asUser(async (tx) => {
      const link = await getMetaLink(tx, subAccountId);
      const client = link?.tokenHint ? await metaClientFor(tx, subAccountId) : AGENCY_LEVELS.includes(ctx.level) ? await agencyMetaClient(tx, ctx.agency.id) : null;
      if (!client) throw new UserFacingError(link?.tokenHint ? "Couldn't use the saved token." : "Connect your own Meta token, or ask your agency to link your ad account.");
      return refreshMetaAssets(tx, subAccountId, client);
    });
    revalidatePath(path(subAccountId));
    return r;
  });
}

export async function customConversionsAction(subAccountId: string, accountId: string): Promise<DataResult<CustomConversion[]>> {
  return runDataAction(async () => {
    const ctx = await requireAdmin(subAccountId);
    return asUser(async (tx) => {
      const link = await getMetaLink(tx, subAccountId);
      const client = link?.tokenHint ? await metaClientFor(tx, subAccountId) : AGENCY_LEVELS.includes(ctx.level) ? await agencyMetaClient(tx, ctx.agency.id) : null;
      if (!client) return [];
      return listCustomConversions(client, accountId);
    });
  });
}

export async function saveLinkAction(
  subAccountId: string,
  data: { adAccountId: string; accountName: string; resultType: "auto" | "purchase" | "schedule"; resultEvents: string[]; campaignFilter: string },
): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await requireAdmin(subAccountId);
    await asUser((tx) => saveMetaLink(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, data));
    revalidatePath(path(subAccountId));
    return null;
  });
}

export async function unlinkAction(subAccountId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireAdmin(subAccountId);
    await asUser((tx) => removeMetaLink(tx, subAccountId));
    revalidatePath(path(subAccountId));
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

async function launcherClient(subAccountId: string) {
  return asUser(async (tx) => {
    const link = await getMetaLink(tx, subAccountId);
    if (!link?.adAccountId) throw new UserFacingError("Link this account's Meta ad account first (Meta Ads → Settings).");
    const client = await metaClientFor(tx, subAccountId);
    if (!client) throw new UserFacingError("Meta isn't connected for this account yet.");
    return { link, client };
  });
}

export type BuilderData = LaunchBuilderData & { media: MediaItem[]; identity: { pageId: string | null; pageName: string | null; instagramUserId: string | null; instagramUsername: string | null } };

/** Everything the builder offers: the ad account, its Pages / Instagram accounts / pixels, and the media library. */
export async function builderDataAction(subAccountId: string): Promise<DataResult<BuilderData>> {
  return runDataAction(async () => {
    await requireLauncher(subAccountId);
    const { link, client } = await launcherClient(subAccountId);
    const [data, media] = await Promise.all([launchBuilderData(client, link.adAccountId!), asUser((tx) => listMedia(tx, subAccountId, { kind: "all" }))]);
    return {
      ...data,
      media: media.filter((m) => m.mime.startsWith("video/") || (m.mime.startsWith("image/") && m.mime !== "image/gif")),
      identity: { pageId: link.pageId, pageName: link.pageName, instagramUserId: link.instagramUserId, instagramUsername: link.instagramUsername },
    };
  });
}

export async function searchTargetingAction(subAccountId: string, q: string): Promise<DataResult<TargetingOption[]>> {
  return runDataAction(async () => {
    await requireLauncher(subAccountId);
    const { link, client } = await launcherClient(subAccountId);
    return searchTargeting(client, link.adAccountId!, q);
  });
}

export async function searchLocationsAction(subAccountId: string, q: string): Promise<DataResult<LocationOption[]>> {
  return runDataAction(async () => {
    await requireLauncher(subAccountId);
    const { client } = await launcherClient(subAccountId);
    return searchLocations(client, q);
  });
}

export async function checkPlacementsAction(subAccountId: string, input: MetaLaunchInput): Promise<DataResult<{ unavailable: string[]; recommendations: string[] } | null>> {
  return runDataAction(async () => {
    await requireLauncher(subAccountId);
    const { link, client } = await launcherClient(subAccountId);
    return checkPlacementsWithMeta(client, link.adAccountId!, input);
  });
}

export async function saveLaunchDraftAction(subAccountId: string, input: MetaLaunchInput, id: string | null): Promise<DataResult<{ id: string; problems: string[] }>> {
  return runDataAction(async () => {
    const ctx = await requireLauncher(subAccountId);
    const r = await asUser((tx) => saveMetaLaunchDraft(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, input, id));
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

/** Pages and Instagram accounts the linked ad account can advertise as (Settings → Ad identity). */
export async function identityOptionsAction(subAccountId: string): Promise<DataResult<Pick<LaunchBuilderData, "pages" | "instagram">>> {
  return runDataAction(async () => {
    await requireAdmin(subAccountId);
    const { link, client } = await launcherClient(subAccountId);
    const d = await launchBuilderData(client, link.adAccountId!);
    return { pages: d.pages, instagram: d.instagram };
  });
}

export async function saveIdentityAction(subAccountId: string, data: { pageId: string; pageName: string; instagramUserId: string | null; instagramUsername: string | null }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireAdmin(subAccountId);
    await asUser((tx) => saveMetaIdentity(tx, subAccountId, data));
    revalidatePath(path(subAccountId));
    return null;
  });
}
