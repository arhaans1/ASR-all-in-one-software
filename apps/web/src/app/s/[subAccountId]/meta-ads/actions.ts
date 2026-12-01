"use server";

import {
  agencyMetaClient,
  canManage,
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
