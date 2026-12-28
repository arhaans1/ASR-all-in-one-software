import { listAgencyStaffAccess, listAgencyTeam, listCallSettings, listPendingInvitations, listRoles, listSubAccounts, teamPhones } from "@asr/core";
import { CallSettingsButton } from "@/components/comm-calls/call-settings";
import { StaffAccess } from "@/components/permissions/staff-access";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormDialog } from "@/components/form-dialog";
import { PendingInvites, RoleBadge } from "@/components/team";
import { InvitePhoneField } from "@/components/invite-phone-field";
import { TeamPhone } from "@/components/team-phone";
import { Avatar, Badge, Field, PageHeader, SelectField, table } from "@/components/ui";
import { asUser, startLoading, requireAgencySection } from "@/lib/session";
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
      calls: await listCallSettings(tx, agencyId),
      phones: await teamPhones(tx, agencyId),
    })),
  );
  const ctx = await requireAgencySection(agencyId, "team");
  const isOwner = ctx.role !== "staff";
  const canManageTeam = ctx.role === "platform_admin" || ctx.permissions.includes("team.manage");
  const { team, invites, staff, roles, subs, calls, phones } = await data();
  const callsOf = (userId: string) => calls.find((c) => c.userId === userId) ?? null;
  const accessOf = (userId: string) => staff.find((p) => p.userId === userId);
  // The agency always keeps an owner (the database refuses too): its only owner can't be demoted or removed.
  const owners = team.filter((m) => m.role === "owner").length;
  const soleOwner = (m: { role: string }) => m.role === "owner" && owners <= 1;
  // Every agency role but Agency owner (docs/HIERARCHY.md "Agency sections"): Admin, Manager, Staff and the agency's
  // own roles. The role decides the agency sections they see; they work in every client account with it.
  const assignable = roles.filter((r) => r.key !== "agency_owner");
  const roleOption = (r: (typeof roles)[number]) => (r.key === "agency_admin" ? "Admin: every agency section" : r.isSystem ? r.name : `${r.name} (custom)`);

  return (
    <>
      <PageHeader
        title="Agency team"
        description="Owners manage the agency and its team. Admins work in every client account; managers and staff only in the accounts you assign. Roles are on the Roles page."
        actions={
          isOwner ? (
            <FormDialog
              trigger="Add user"
              title="Add someone to the agency"
              description="They're on the team straight away and can sign in with this email. We email them how."
              action={inviteAgencyMemberAction.bind(null, agencyId)}
              submitLabel="Add to team"
            >
              <Field label="Name" name="name" autoFocus maxLength={100} placeholder="Optional" />
              <Field label="Email" name="email" type="email" required placeholder="name@company.com" />
              <InvitePhoneField help="They can sign in with a WhatsApp code sent to this number, or a code by email." />
              <div>
                <SelectField label="Role" name="role" defaultValue={assignable.find((r) => r.key === "agency_admin")?.id ?? "staff"}>
                  <option value="owner">Owner: also manages the agency and team</option>
                  {assignable.map((r) => (
                    <option key={r.id} value={r.id}>
                      {roleOption(r)}
                    </option>
                  ))}
                </SelectField>
                <p className="mt-1 text-xs text-muted">They work in every client account with this role, and see the agency sections it includes (Roles page). Narrow their client accounts later.</p>
              </div>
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
              <th className={table.th}>Client calls</th>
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
                      <TeamPhone agencyId={agencyId} subAccountId={null} userId={m.userId} name={m.name ?? m.email ?? "This person"} info={phones.get(m.userId)} />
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
                    {m.role === "staff" && m.roleName && m.roleName !== "Agency admin" ? <Badge>{m.roleName}</Badge> : <RoleBadge role={m.role} />}
                    {isOwner && !soleOwner(m) ? (
                      <FormDialog
                        trigger="Change"
                        triggerVariant="ghost"
                        triggerSize="sm"
                        plusIcon={false}
                        triggerLabel={`Change role for ${m.name ?? m.email ?? "this person"}`}
                        title={`Change ${m.name ?? m.email ?? "this person"}'s role`}
                        description="Owners also manage the agency, its team and billing. Other roles work in every client account and see the agency sections the role includes."
                        action={setAgencyRoleAction.bind(null, agencyId, m.userId)}
                        submitLabel="Change role"
                      >
                        <SelectField label="Role" name="role" defaultValue={m.role === "owner" ? "owner" : (m.roleId ?? assignable.find((r) => r.key === "agency_admin")?.id ?? "staff")}>
                          <option value="owner">Owner</option>
                          {assignable.map((r) => (
                            <option key={r.id} value={r.id}>
                              {roleOption(r)}
                            </option>
                          ))}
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
                <td className={table.td}>
                  {canManageTeam || isOwner || m.userId === ctx.userId ? (
                    <CallSettingsButton agencyId={agencyId} userId={m.userId} name={m.name ?? m.email ?? "Teammate"} settings={callsOf(m.userId)} />
                  ) : (
                    <span className="text-xs text-muted">{callsOf(m.userId)?.enabled ? "On" : "Off"}</span>
                  )}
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
                      description="They lose access to the agency and every client account it covers straight away. You can add them again later."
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
