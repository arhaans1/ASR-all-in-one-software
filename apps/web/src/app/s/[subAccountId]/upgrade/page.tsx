import { FEATURES, hasRequestedUpgrade } from "@asr/core";
import { Lock } from "lucide-react";
import { notFound } from "next/navigation";
import { Card, CardBody, PageHeader } from "@/components/ui";
import { hidePlanPurchases } from "@/lib/native-app";
import { asUser, requireSubAccount } from "@/lib/session";
import { RequestUpgradeButton } from "./request-button";

export const metadata = { title: "Upgrade" };

/** A feature the plan has locked: what it is, and a "Request upgrade" the agency sees (self-upgrade comes later). */
export default async function UpgradePage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ feature?: string }> }) {
  const { subAccountId } = await params;
  const { feature } = await searchParams;
  const ctx = await requireSubAccount(subAccountId);
  const def = FEATURES.find((f) => f.key === feature);
  if (!def || ctx.features[def.key] !== "locked") notFound();
  if (await hidePlanPurchases()) {
    return (
      <>
        <PageHeader title={def.label} />
        <Card className="max-w-xl">
          <CardBody className="text-sm text-ink">{def.label} isn&apos;t switched on for this account.</CardBody>
        </Card>
      </>
    );
  }
  const requested = await asUser((tx) => hasRequestedUpgrade(tx, subAccountId, def.key));
  return (
    <>
      <PageHeader title={def.label} description="This isn't part of your current plan." />
      <Card className="max-w-xl">
        <CardBody className="flex gap-4">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-warning/10 text-warning">
            <Lock className="size-5" />
          </span>
          <div className="space-y-2 text-sm">
            <p className="text-ink">
              <strong>{def.label}</strong> is locked on this account&apos;s plan. Ask {ctx.agency.name} to upgrade your plan to switch it on.
            </p>
            <p className="text-muted">Your data and settings stay as they are; the feature&apos;s pages and data open again once it&apos;s switched on.</p>
            <div className="pt-2">
              <RequestUpgradeButton subAccountId={subAccountId} feature={def.key} agencyName={ctx.agency.name} requested={requested} />
            </div>
          </div>
        </CardBody>
      </Card>
    </>
  );
}
