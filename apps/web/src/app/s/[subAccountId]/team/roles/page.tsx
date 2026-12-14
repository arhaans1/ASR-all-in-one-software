import { canManage, isPlatformOwner, listAgencySuperadminKeys, listSubAccountRoles, myRoleRank } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { AccountRoles } from "@/components/permissions/account-roles";
import { PageHeader } from "@/components/ui";
import { asUser, requireSubAccount } from "@/lib/session";

export const metadata = { title: "Roles" };

/** Team → Roles: this client account's own role templates (e.g. Sales closer, Media buyer) for invites and permissions. */
export default async function SubAccountRolesPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  if (!canManage(ctx.level)) notFound();
  const { roles, superadmin, platformOwner, rank } = await asUser(async (tx) => ({
    roles: await listSubAccountRoles(tx, ctx.agency.id, subAccountId),
    superadmin: await listAgencySuperadminKeys(tx, ctx.agency.id),
    platformOwner: await isPlatformOwner(tx),
    rank: await myRoleRank(tx, ctx.agency.id, subAccountId, ctx.userId),
  }));
  return (
    <>
      <PageHeader
        title="Roles"
        description={`Role templates for ${ctx.subAccount.name}. Pick one when you invite someone or change their permissions. Editing a role updates everyone who has it.`}
        actions={
          <Link href={`/s/${subAccountId}/team`} className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
            <ArrowLeft className="size-4" /> Team
          </Link>
        }
      />
      <AccountRoles
        subAccountId={subAccountId}
        roles={roles.filter((r) => r.level === "sub_account")}
        enabledSuperadmin={superadmin.filter((k) => k.enabled).map((k) => k.key)}
        actorHolds={platformOwner ? null : ctx.permissions}
        myRank={rank}
      />
    </>
  );
}
