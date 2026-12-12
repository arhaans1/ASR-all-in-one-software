import { agencyAppBrand } from "@asr/core";
import type { Metadata } from "next";
import { appMetadata, appMetadataFor } from "@/lib/pwa";
import { getShellData, requireAgency, requireSubAccount } from "@/lib/session";

/**
 * The one agency behind everything the person works in, for screens outside one account ("/", /workspaces, My profile),
 * so those screens keep that agency's white-label brand. Null for the super admin, people in several agencies, or none.
 */
export async function homeAgency(): Promise<{ id: string; name: string; branding: Record<string, unknown> } | null> {
  const { workspaces: ws, superAdmin } = await getShellData();
  const agencyIds = new Set([...ws.agencies.map((a) => a.id), ...ws.subAccounts.map((s) => s.agencyId)]);
  if (superAdmin || agencyIds.size !== 1) return null;
  const [agencyId] = agencyIds;
  const ctx = ws.agencies.length > 0 ? await requireAgency(agencyId!) : await requireSubAccount(ws.subAccounts[0]!.id);
  return ctx.agency;
}

/**
 * The installed app's branding on the screens outside one account: when everything the person works in belongs to one
 * agency, that agency's, so an app installed from (or opening on) these screens never switches to another brand
 * (docs/ARCHITECTURE.md "Installed app branding"); otherwise the platform's.
 */
export async function homeAppMetadata(): Promise<Metadata> {
  try {
    const agency = await homeAgency();
    return agency ? appMetadataFor(agencyAppBrand(agency)) : appMetadata;
  } catch {
    return appMetadata; // signed out (the page itself sends them to sign in)
  }
}
