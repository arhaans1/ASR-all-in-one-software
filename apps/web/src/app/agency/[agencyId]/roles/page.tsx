import { editableSystemRoleIds, isPlatformOwner, listAgencySuperadminKeys, listRoles, myAgencyWideKeys } from "@asr/core";
import { PageHeader } from "@/components/ui";
import { asUser, requireAgencySection } from "@/lib/session";
import { RolesManager } from "./roles-manager";

export const metadata = { title: "Roles" };

export default async function RolesPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgencySection(agencyId, "roles");
  const { roles, superadmin, platformOwner, mine, editable } = await asUser(async (tx) => ({
    roles: await listRoles(tx, agencyId),
    superadmin: await listAgencySuperadminKeys(tx, agencyId),
    platformOwner: await isPlatformOwner(tx),
    // What the editor holds agency-wide (you can only give what you have).
    mine: await myAgencyWideKeys(tx, agencyId, ctx.userId),
    // System roles this person can edit for the agency (docs/HIERARCHY.md "Editing system roles").
    editable: await editableSystemRoleIds(tx, agencyId),
  }));
  const canEdit = platformOwner || ctx.permissions.includes("team.manage");
  return (
    <>
      <PageHeader title="Roles" description="System roles come built in; you can change them for your agency and reset them to the default at any time. Clone one to make a custom role. Changes apply to everyone who has the role." />
      <RolesManager agencyId={agencyId} roles={roles} canEdit={canEdit} editableSystem={editable} platformOwner={platformOwner} superadmin={superadmin} actorHolds={platformOwner ? null : mine} />
    </>
  );
}
