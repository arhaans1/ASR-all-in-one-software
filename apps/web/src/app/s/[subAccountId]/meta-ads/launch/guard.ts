import { getMetaLink } from "@asr/core";
import { notFound } from "next/navigation";
import { asUser, requireModule } from "@/lib/session";

/** The builder pages need Meta Ads and the "Create and activate Meta ad campaigns" permission. */
export async function requireLaunchPage(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "meta_ads");
  if (ctx.level !== "platform_admin" && !ctx.permissions.includes("meta_ads.launch")) notFound();
  const link = await asUser((tx) => getMetaLink(tx, subAccountId));
  return { ctx, link };
}
