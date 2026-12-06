import { listMetaAdAccounts, pickMetaAdAccount } from "@asr/core";
import { notFound } from "next/navigation";
import { asUser, requireModule } from "@/lib/session";

/** The builder pages need Meta Ads and the "Create and activate Meta ad campaigns" permission. */
export async function requireLaunchPage(subAccountId: string, wanted?: string | null) {
  const ctx = await requireModule(subAccountId, "meta_ads");
  if (ctx.level !== "platform_admin" && !ctx.permissions.includes("meta_ads.launch")) notFound();
  const accounts = await asUser((tx) => listMetaAdAccounts(tx, subAccountId));
  // The ad account to launch in: the one asked for (?account=), else the first linked.
  return { ctx, accounts, account: pickMetaAdAccount(accounts, wanted) ?? accounts[0] ?? null };
}
