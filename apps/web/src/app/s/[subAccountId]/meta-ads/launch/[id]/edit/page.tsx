import { getMetaLaunch } from "@asr/core";
import { notFound, redirect } from "next/navigation";
import { ButtonLink, PageHeader } from "@/components/ui";
import { asUser } from "@/lib/session";
import { LaunchBuilder } from "../../builder";
import { requireLaunchPage } from "../../guard";

export const metadata = { title: "Edit Meta campaign" };

export default async function EditLaunchPage({ params }: { params: Promise<{ subAccountId: string; id: string }> }) {
  const { subAccountId, id } = await params;
  await requireLaunchPage(subAccountId);
  const launch = await asUser((tx) => getMetaLaunch(tx, subAccountId, id)).catch(() => null);
  if (!launch) notFound();
  const detail = `/s/${subAccountId}/meta-ads/launch/${id}`;
  // Once anything exists in Meta, changes are made there (Ads Manager); a copy can be edited here.
  if (launch.ids.campaign || !["draft", "failed"].includes(launch.status)) redirect(detail);
  return (
    <div className="space-y-6">
      <PageHeader title={`Edit ${launch.name}`} description="Still a draft: nothing has been created in Meta yet." actions={<ButtonLink href={detail} variant="ghost">Cancel</ButtonLink>} />
      <LaunchBuilder subAccountId={subAccountId} id={id} initial={launch.payload} adAccountId={launch.adAccountId} />
    </div>
  );
}
