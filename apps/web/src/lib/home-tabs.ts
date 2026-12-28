import "server-only";
import { hasAgencyVisit, isPaused, soleAgency } from "@asr/core";
import { accountSections } from "@/components/shell/account-nav";
import { agencySections } from "@/components/shell/agency-nav";
import { bottomTabs, type BottomTab } from "@/components/shell/bottom-tabs-model";
import { asUser, getShellData, requireAgencyHub, requireSubAccount } from "@/lib/session";

/**
 * The phone's bottom tabs on My profile (docs/UI.md "Bottom tabs on phones"): those of the workspace they came from
 * (`last`, already known to be theirs), else of their only agency or client account, built from the same menu with the
 * same access checks. Null when there's no such workspace or it's closed to them now (paused, locked by onboarding, a
 * support visit that ended): the frame's own menu gives the tabs then.
 */
export async function workspaceTabs(last: { kind: "agency" | "s"; id: string } | null): Promise<BottomTab[] | null> {
  const { workspaces: ws, superAdmin } = await getShellData();
  const agency = soleAgency(ws, superAdmin);
  const only = agency ? { kind: "agency" as const, id: agency.id } : !superAdmin && !ws.agencies.length && ws.subAccounts.length === 1 ? { kind: "s" as const, id: ws.subAccounts[0]!.id } : null;
  const at = last ?? only;
  if (!at) return null;
  try {
    const tabs = at.kind === "agency" ? await agencyTabs(at.id) : await accountTabs(at.id);
    return tabs.length ? tabs : null;
  } catch {
    return null; // a 404 or redirect of that workspace's own check must not take My profile with it
  }
}

async function agencyTabs(id: string): Promise<BottomTab[]> {
  const ctx = await requireAgencyHub(id);
  if (ctx.role === "platform_admin" && !(await asUser((tx) => hasAgencyVisit(tx, id)))) return [];
  return bottomTabs("agency", agencySections(id, ctx));
}

async function accountTabs(id: string): Promise<BottomTab[]> {
  const ctx = await requireSubAccount(id);
  // Closed to them, as in the account's own frame.
  if ((isPaused(ctx.billing) && ctx.permissions.length === 0) || (ctx.agencyBilling.paused && ctx.level !== "platform_admin")) return [];
  // The tabs read their unread counts themselves (GET /api/nav-unread).
  return bottomTabs("account", await accountSections(id, ctx, async () => 0));
}
