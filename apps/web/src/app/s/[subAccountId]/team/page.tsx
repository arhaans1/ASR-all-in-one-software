import { canManage, listPendingInvitations, listSubAccountTeam } from "@asr/core";
import { UserPlus, Users } from "lucide-react";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { FormDialog } from "@/components/form-dialog";
import { ModuleCheckboxes, moduleLabels, PendingInvites, RoleBadge } from "@/components/team";
import { Avatar, Card, EmptyState, Field, PageHeader, SelectField } from "@/components/ui";
import { asUser, requireSubAccount } from "@/lib/session";
import {
  inviteSubAccountMemberAction,
  removeSubAccountMemberAction,
  updateSubAccountMemberAction,
} from "../../../team-actions";

export const metadata = { title: "Team" };

export default async function SubAccountTeamPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  if (!canManage(ctx.level)) notFound();

  const { team, invites } = await asUser(async (tx) => ({
    team: await listSubAccountTeam(tx, subAccountId),
    invites: await listPendingInvitations(tx, { agencyId: ctx.agency.id, subAccountId }),
  }));

  const invite = (
    <FormDialog
      trigger="Invite"
      title={`Invite to ${ctx.subAccount.name}`}
      description="You'll get a link to send them. They sign in with this email to join."
      action={inviteSubAccountMemberAction.bind(null, subAccountId)}
      submitLabel="Create invite link"
      keepOpenOnSuccess
    >
      <Field label="Email" name="email" type="email" required autoFocus placeholder="name@company.com" />
      <SelectField label="Role" name="role" defaultValue="user">
        <option value="user">Team member: only the modules below</option>
        <option value="admin">Admin: everything, can invite others</option>
      </SelectField>
      <ModuleCheckboxes selected={["contacts"]} />
    </FormDialog>
  );

  return (
    <>
      <PageHeader
        title="Team"
        description={`People at ${ctx.subAccount.name} who can sign in. ${ctx.agency.name}'s agency team always has access.`}
        actions={invite}
      />
      {team.length === 0 ? (
        <EmptyState icon={Users} title="No team members yet" action={invite}>
          Invite the client or their staff. You choose exactly what each person can open.
        </EmptyState>
      ) : (
        <Card>
          <ul className="divide-y divide-line">
            {team.map((m) => (
              <li key={m.userId} className="px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar name={m.name ?? m.email ?? "?"} />
                    <div className="min-w-0">
                      <p className="truncate font-medium text-ink">{m.name ?? m.email}</p>
                      <p className="truncate text-xs text-muted">{m.email}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <RoleBadge role={m.role} />
                    {m.role === "user" ? (
                      <span className="hidden text-xs text-muted sm:inline">{moduleLabels(m.modules).join(", ") || "No modules yet"}</span>
                    ) : null}
                  </div>
                </div>
                <details className="group mt-3 pl-11">
                  <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-sm font-medium text-brand">
                    <UserPlus className="size-3.5" /> Change access
                  </summary>
                  <div className="mt-3 flex flex-col gap-3 rounded-lg border border-line bg-surface-muted/40 p-4 sm:flex-row sm:items-end sm:justify-between">
                    <ActionForm
                      action={updateSubAccountMemberAction.bind(null, subAccountId, m.userId)}
                      className="flex-1 space-y-3"
                      successMessage="Access updated."
                    >
                      <SelectField label="Role" name="role" defaultValue={m.role} className="max-w-xs">
                        <option value="user">Team member</option>
                        <option value="admin">Admin</option>
                      </SelectField>
                      <ModuleCheckboxes selected={m.modules} />
                      <SubmitButton size="sm">Save access</SubmitButton>
                    </ActionForm>
                    <ActionForm action={removeSubAccountMemberAction.bind(null, subAccountId, m.userId)} successMessage="Removed from the team.">
                      <SubmitButton variant="danger" size="sm">
                        Remove from team
                      </SubmitButton>
                    </ActionForm>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <PendingInvites invites={invites} path={`/s/${subAccountId}/team`} canManage />
    </>
  );
}
