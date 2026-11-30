import { canManage, listPendingInvitations, listSubAccountTeam } from "@asr/core";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ModuleCheckboxes, moduleLabels, PendingInvites, roleLabel } from "@/components/team";
import { Card, EmptyState, Field, inputClass, PageHeader } from "@/components/ui";
import { asUser, requireSubAccount } from "@/lib/session";
import {
  inviteSubAccountMemberAction,
  removeSubAccountMemberAction,
  updateSubAccountMemberAction,
} from "../../../team-actions";

export default async function SubAccountTeamPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  if (!canManage(ctx.level)) notFound();
  const path = `/s/${subAccountId}/team`;

  const { team, invites } = await asUser(async (tx) => ({
    team: await listSubAccountTeam(tx, subAccountId),
    invites: await listPendingInvitations(tx, { agencyId: ctx.agency.id, subAccountId }),
  }));

  return (
    <>
      <PageHeader
        title="Team"
        subtitle={`People at ${ctx.subAccount.name} who can sign in. ${ctx.agency.name}'s agency team always has access.`}
      />
      <div className="grid gap-6 xl:grid-cols-[1fr_340px]">
        <section className="min-w-0">
          {team.length === 0 ? (
            <EmptyState title="No team members yet">Invite the client or their staff with the form.</EmptyState>
          ) : (
            <ul className="space-y-3">
              {team.map((m) => (
                <li key={m.userId}>
                  <Card>
                    <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-medium">{m.name ?? m.email}</p>
                        <p className="text-xs text-muted">
                          {m.email} · {roleLabel(m.role)}
                          {m.role === "user" ? ` · ${moduleLabels(m.modules).join(", ") || "no modules yet"}` : ""}
                        </p>
                      </div>
                      <ActionForm action={removeSubAccountMemberAction.bind(null, subAccountId, m.userId)}>
                        <SubmitButton variant="danger" small>
                          Remove
                        </SubmitButton>
                      </ActionForm>
                    </div>
                    <details>
                      <summary className="cursor-pointer text-sm text-brand">Change access</summary>
                      <ActionForm
                        action={updateSubAccountMemberAction.bind(null, subAccountId, m.userId)}
                        className="mt-3 space-y-3"
                      >
                        <label className="block text-sm">
                          <span className="mb-1 block font-medium">Role</span>
                          <select name="role" defaultValue={m.role} className={`${inputClass} w-full`}>
                            <option value="user">Team member</option>
                            <option value="admin">Admin</option>
                          </select>
                        </label>
                        <ModuleCheckboxes selected={m.modules} />
                        <SubmitButton small>Save</SubmitButton>
                      </ActionForm>
                    </details>
                  </Card>
                </li>
              ))}
            </ul>
          )}
          <PendingInvites invites={invites} path={path} canManage />
        </section>

        <Card className="h-fit">
          <h2 className="mb-1 font-semibold">Invite someone</h2>
          <p className="mb-4 text-sm text-muted">You'll get a link to send them. They sign in with this email to join.</p>
          <ActionForm action={inviteSubAccountMemberAction.bind(null, subAccountId)} className="space-y-4" resetOnSuccess>
            <Field label="Email" name="email" type="email" required />
            <label className="block text-sm">
              <span className="mb-1 block font-medium">Role</span>
              <select name="role" defaultValue="user" className={`${inputClass} w-full`}>
                <option value="user">Team member: only the modules below</option>
                <option value="admin">Admin: everything, can invite others</option>
              </select>
            </label>
            <ModuleCheckboxes selected={["contacts"]} />
            <SubmitButton className="w-full">Create invite link</SubmitButton>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
