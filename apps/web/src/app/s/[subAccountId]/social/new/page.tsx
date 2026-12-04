import { getSocialSettings, listSocialAccounts } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import { notFound } from "next/navigation";
import { ButtonLink, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { SocialComposer } from "../composer";
import { canScheduleSocial } from "../permissions";

export const metadata = { title: "New post" };

export default async function NewSocialPostPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ date?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireModule(subAccountId, "social");
  const perms = ctx.level === "platform_admin" ? null : ctx.permissions;
  if (perms && !perms.includes("social.create")) notFound();
  const { accounts, settings } = await asUser(async (tx) => ({ accounts: await listSocialAccounts(tx, subAccountId), settings: await getSocialSettings(tx, subAccountId) }));
  return (
    <div className="space-y-4">
      <PageHeader
        title="New post"
        actions={
          <ButtonLink href={`/s/${subAccountId}/social`} variant="secondary" size="sm">
            <ArrowLeft /> Planner
          </ButtonLink>
        }
      />
      <SocialComposer
        subAccountId={subAccountId}
        accounts={accounts}
        post={null}
        requireApproval={settings.requireApproval}
        canSchedule={canScheduleSocial(perms, settings.requireApproval)}
        defaultDate={/^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? "") ? sp.date : null}
      />
    </div>
  );
}
