import { listAgencyStaffAccess, listAgencyTeam, listPendingInvitations, listRoles, listSubAccounts } from "@asr/core";
import { StaffAccess } from "@/components/permissions/staff-access";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormDialog } from "@/components/form-dialog";
import { PendingInvites, RoleBadge } from "@/components/team";
import { Avatar, Field, PageHeader, SelectField, table } from "@/components/ui";
import { asUser, requireAgency, startLoading } from "@/lib/session";
import { inviteAgencyMemberAction, removeAgencyMemberAction, setAgencyMemberNameAction, setAgencyRoleAction } from "../../../team-actions";

export const metadata = { title: "Agency team" };

export default async function AgencyTeamPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  // Started while the access check runs (RLS applies).
  const data = startLoading(
    asUser(async (tx) => ({
      team: await listAgencyTeam(tx, agencyId),
      invites: await listPendingInvitations(tx, { agencyId }),
      staff: await listAgencyStaffAccess(tx, agencyId),
      roles: (await listRoles(tx, agencyId)).filter((r) => r.level === "agency"),
      subs: await listSubAccounts(tx, agencyId),
    })),
  );
  const ctx = await requireAgency(agencyId);
  const isOwner = ctx.role !== "staff";
  const canManageTeam = ctx.role === "platform_admin" || ctx.permissions.includes("team.manage");
  const { team, invites, staff, roles, subs } = await data();
  const accessOf = (userId: string) => staff.find((p) => p.userId === userId);
  // The agency always keeps an owner (the database refuses too): its only owner can't be demoted or removed.
  const owners = team.filter((m) => m.role === "owner").length;
  const soleOwner = (m: { role: string }) => m.role === "owner" && owners <= 1;

  return (
    <>
      <PageHeader
        title="Agency team"
        description="Owners manage the agency and its team. Admins work in every client account; managers and staff only in the accounts you assign. Roles are on the Roles page."
        actions={
          isOwner ? (
            <FormDialog
              trigger="Invite"
              title="Invite to the agency"
              description="You'll get a link to send them. They sign in with this email to join."
              action={inviteAgencyMemberAction.bind(null, agencyId)}
              submitLabel="Create invite link"
              keepOpenOnSuccess
            >
              <Field label="Email" name="email" type="email" required autoFocus placeholder="name@company.com" />
              <SelectField label="Role" name="role" defaultValue="staff">
                <option value="staff">Admin: works in every client account</option>
                <option value="owner">Owner: also manages the agency and team</option>
              </SelectField>
            </FormDialog>
          ) : null
        }
      />
      <div className={table.wrap}>
        <table className={table.table}>
          <thead className={table.head}>
            <tr>
              <th className={table.th}>Member</th>
              <th className={table.th}>Role</th>
              <th className={table.th}>Client accounts</th>
              {isOwner ? <th className={`${table.th} text-right`}>
                <span className="sr-only">Actions</span>
              </th> : null}
            </tr>
          </thead>
          <tbody>
            {team.map((m) => (
              <tr key={m.userId} className={table.row}>
                <td className={table.td}>
                  <div className="flex items-center gap-3">
                    <Avatar name={m.name ?? m.email ?? "?"} />
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">
                        {m.name ?? m.email}
                        {m.userId === ctx.userId ? <span className="font-normal text-muted"> (you)</span> : null}
                      </p>
                      <p className="truncate text-xs text-muted">{m.email}</p>
                    </div>
                    {isOwner ? (
                      <FormDialog
                        trigger="Rename"
                        triggerVariant="ghost"
                        triggerSize="sm"
                        plusIcon={false}
                        triggerLabel={`Rename ${m.name ?? m.email ?? "this person"}`}
                        title={`Rename ${m.name ?? m.email ?? "this person"}`}
                        description="Their name everywhere in the app. Only they can change their sign-in email, on their own profile."
                        action={setAgencyMemberNameAction.bind(null, agencyId, m.userId)}
                        submitLabel="Save name"
                      >
                        <Field label="Name" name="name" defaultValue={m.name ?? ""} required maxLength={120} autoFocus />
                      </FormDialog>
                    ) : null}
                  </div>
                </td>
                <td className={table.td}>
                  <div className="flex items-center gap-1.5">
                    <RoleBadge role={m.role} />
                    {isOwner && !soleOwner(m) ? (
                      <FormDialog
                        trigger="Change"
                        triggerVariant="ghost"
                        triggerSize="sm"
                        plusIcon={false}
                        triggerLabel={`Change role for ${m.name ?? m.email ?? "this person"}`}
                        title={`Change ${m.name ?? m.email ?? "this person"}'s role`}
                        description="Owners also manage the agency, its team and billing. Admins work in every client account."
                        action={setAgencyRoleAction.bind(null, agencyId, m.userId)}
                        submitLabel="Change role"
                      >
                        <SelectField label="Role" name="role" defaultValue={m.role}>
                          <option value="owner">Owner</option>
                          <option value="staff">Admin</option>
                        </SelectField>
                      </FormDialog>
                    ) : null}
                  </div>
                </td>
                <td className={table.td}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-muted">
                      {accessOf(m.userId)?.agencyWide ? `All · ${accessOf(m.userId)!.agencyWide!.roleName}` : `${accessOf(m.userId)?.assigned.length ?? 0} assigned`}
                    </span>
                    {canManageTeam && m.userId !== ctx.userId ? (
                      <StaffAccess
                        agencyId={agencyId}
                        person={{ userId: m.userId, name: m.name ?? m.email ?? "them", agencyWide: accessOf(m.userId)?.agencyWide ?? null, assigned: accessOf(m.userId)?.assigned ?? [] }}
                        roles={roles.map((r) => ({ id: r.id, name: r.name }))}
                        subAccounts={subs.map((s) => ({ id: s.id, name: s.name }))}
                      />
                    ) : null}
                  </div>
                </td>
                {isOwner ? (
                  <td className={`${table.td} text-right`}>
                    {soleOwner(m) ? (
                      <span className="text-xs text-muted">The only owner</span>
                    ) : m.userId === ctx.userId ? null : (
                    <ConfirmDialog
                      trigger="Remove"
                      triggerClassName="text-danger hover:text-danger"
                      title={`Remove ${m.name ?? m.email ?? "this person"} from ${ctx.agency.name}?`}
                      description="They lose access to the agency and every client account it covers straight away. You can invite them again later."
                      action={removeAgencyMemberAction.bind(null, agencyId, m.userId)}
                      confirmLabel="Remove"
                      successMessage="Removed from the agency."
                    />
                    )}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <PendingInvites invites={invites} path={`/agency/${agencyId}/team`} canManage={isOwner} />
    </>
  );
}
