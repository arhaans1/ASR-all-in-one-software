import { defaultLaunchInput } from "@asr/core/meta-ads-launch-spec";
import { Link2 } from "lucide-react";
import { ButtonLink, EmptyState, PageHeader } from "@/components/ui";
import { LaunchBuilder } from "../builder";
import { requireLaunchPage } from "../guard";

export const metadata = { title: "New Meta campaign" };

export default async function NewLaunchPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ account?: string }> }) {
  const { subAccountId } = await params;
  const { account: link } = await requireLaunchPage(subAccountId, (await searchParams).account);
  const base = `/s/${subAccountId}/meta-ads`;
  return (
    <div className="space-y-6">
      <PageHeader title="New Meta campaign" description="Created in the ad account you pick, paused. Nothing spends until you activate it." actions={<ButtonLink href={`${base}?tab=campaigns`} variant="ghost">Back to campaigns</ButtonLink>} />
      {!link ? (
        <EmptyState icon={Link2} title="Link an ad account first" action={<ButtonLink href={`${base}?tab=settings`}>Open Meta Ads settings</ButtonLink>}>
          Campaigns are created in this account&apos;s linked Meta ad account. Connect Meta and link one in Settings, then come back here.
        </EmptyState>
      ) : (
        <LaunchBuilder
          subAccountId={subAccountId}
          id={null}
          adAccountId={link.adAccountId}
          initial={defaultLaunchInput({ pageId: link.pageId ?? undefined, pageName: link.pageName ?? undefined, instagramUserId: link.instagramUserId, instagramUsername: link.instagramUsername })}
        />
      )}
    </div>
  );
}
