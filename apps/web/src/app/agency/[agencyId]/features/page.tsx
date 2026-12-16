import { agencyEntitlements, isPlatformOwner, listClientPlans, listSnapshots, listSubAccountPlans, saasOverview } from "@asr/core";
import { PageHeader } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, startLoading, requireAgencySection } from "@/lib/session";
import { FeaturesManager } from "./features-manager";
import { SellClientAccounts } from "./sell-client-accounts";

export const metadata = { title: "Plans & features" };

export default async function FeaturesPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  // Started while the access check runs (RLS applies).
  const load = startLoading(
    asUser(async (tx) => ({
      entitlements: await agencyEntitlements(tx, agencyId),
      plans: await listClientPlans(tx, agencyId),
      accounts: await listSubAccountPlans(tx, agencyId),
      platformOwner: await isPlatformOwner(tx),
      snapshots: (await listSnapshots(tx, agencyId)).map((s) => ({ id: s.id, name: s.name })),
      saas: await saasOverview(tx, agencyId),
    })),
  );
  const ctx = await requireAgencySection(agencyId, "plans");
  const data = await load();
  const { saas, ...plans } = data;
  const canManagePlans = data.platformOwner || ctx.permissions.includes("saas_plans.manage");
  return (
    <>
      <PageHeader title="Plans & features" description="Out-of-plan features are hidden (gone from menus and pages) or locked (shown with an upgrade prompt). Their pages and data are closed either way." />
      <FeaturesManager agencyId={agencyId} {...plans} canManagePlans={canManagePlans} />
      <SellClientAccounts agencyId={agencyId} origin={await requestOrigin()} {...saas} canManage={canManagePlans} />
    </>
  );
}
