import { FEATURES } from "@asr/core";
import { Lock } from "lucide-react";
import { notFound } from "next/navigation";
import { Card, CardBody, PageHeader } from "@/components/ui";
import { requireSubAccount } from "@/lib/session";

export const metadata = { title: "Upgrade" };

/** A feature the plan has locked: what it is, and who to ask (self-upgrade comes later). */
export default async function UpgradePage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ feature?: string }> }) {
  const { subAccountId } = await params;
  const { feature } = await searchParams;
  const ctx = await requireSubAccount(subAccountId);
  const def = FEATURES.find((f) => f.key === feature);
  if (!def || ctx.features[def.key] !== "locked") notFound();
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
            <p className="text-muted">Your data and settings stay as they are; nothing in this feature runs until it&apos;s switched on.</p>
          </div>
        </CardBody>
      </Card>
    </>
  );
}
