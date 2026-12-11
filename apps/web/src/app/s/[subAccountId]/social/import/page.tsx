import { getSocialSettings, listSocialAccounts } from "@asr/core";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { BackToPlanner } from "../social-header";
import { asUser, requireModule } from "@/lib/session";
import { canScheduleSocial } from "../permissions";
import { SocialImport } from "./social-import";

export const metadata = { title: "Bulk upload posts" };

export default async function SocialImportPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "social");
  const perms = ctx.level === "platform_admin" ? null : ctx.permissions;
  if (perms && !perms.includes("social.create")) notFound();
  const { accounts, settings } = await asUser(async (tx) => ({ accounts: await listSocialAccounts(tx, subAccountId), settings: await getSocialSettings(tx, subAccountId) }));
  return (
    <div className="space-y-4">
      <div>
        <BackToPlanner subAccountId={subAccountId} />
        <PageHeader
          title="Bulk upload posts"
          description="Add many posts at once from a CSV file: one row per post, to the accounts you pick."
        />
      </div>
      <SocialImport
        subAccountId={subAccountId}
        accounts={accounts.map((a) => ({ id: a.id, name: a.name, platform: a.platform }))}
        canSchedule={canScheduleSocial(perms, settings.requireApproval)}
        requireApproval={settings.requireApproval}
        timezone={ctx.subAccount.timezone || "Asia/Kolkata"}
      />
    </div>
  );
}
