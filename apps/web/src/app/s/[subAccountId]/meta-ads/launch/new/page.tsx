import { defaultLaunchInput } from "@asr/core/meta-ads-launch-spec";
import { ButtonLink, PageHeader } from "@/components/ui";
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
        <p className="rounded-lg bg-warning/10 p-4 text-sm text-warning">
          Link this account&apos;s Meta ad account first in <a className="underline" href={`${base}?tab=settings`}>Meta Ads → Settings</a>.
        </p>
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
