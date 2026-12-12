import { agencyAppBrand } from "@asr/core";
import type { Metadata } from "next";
import { appMetadata, appMetadataFor } from "@/lib/pwa";
import { getShellData, requireAgency, requireSubAccount } from "@/lib/session";

/**
 * The installed app's branding on the screens outside one account ("/" and the /workspaces chooser): when everything
 * the person works in belongs to one agency, that agency's, so an app installed from (or opening on) these screens
 * never switches to another brand (docs/ARCHITECTURE.md "Installed app branding"); otherwise the platform's.
 */
export async function homeAppMetadata(): Promise<Metadata> {
  try {
    const { workspaces: ws, superAdmin } = await getShellData();
    const agencyIds = new Set([...ws.agencies.map((a) => a.id), ...ws.subAccounts.map((s) => s.agencyId)]);
    if (superAdmin || agencyIds.size !== 1) return appMetadata;
    const [agencyId] = agencyIds;
    const ctx = ws.agencies.length > 0 ? await requireAgency(agencyId!) : await requireSubAccount(ws.subAccounts[0]!.id);
    return appMetadataFor(agencyAppBrand(ctx.agency));
  } catch {
    return appMetadata; // signed out (the page itself sends them to sign in)
  }
}
