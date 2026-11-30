import { listAgencyTeam, listPendingInvitations, listSubAccounts, resolveBranding } from "@asr/core";
import Link from "next/link";
import type { CSSProperties } from "react";
import { ActionForm, AutoSubmitSelect, SubmitButton } from "@/components/action-form";
import { PendingInvites, roleLabel } from "@/components/team";
import { TopBar } from "@/components/top-bar";
import { Card, EmptyState, Field, inputClass, PageHeader } from "@/components/ui";
import { asUser, requireAgency, requireUser } from "@/lib/session";
import { createSubAccountAction } from "../../actions";
import { inviteAgencyMemberAction, removeAgencyMemberAction, setAgencyRoleAction } from "../../team-actions";

export default async function AgencyPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const user = await requireUser();
  const ctx = await requireAgency(agencyId);
  const isOwner = ctx.role !== "staff";
  const path = `/agency/${agencyId}`;

  const { subs, team, invites } = await asUser(async (tx) => ({
    subs: await listSubAccounts(tx, agencyId),
    team: await listAgencyTeam(tx, agencyId),
    invites: await listPendingInvitations(tx, { agencyId }),
  }));

  const brand = resolveBranding(ctx.agency.branding);
  const style = brand.primaryColor ? ({ "--brand": brand.primaryColor } as CSSProperties) : undefined;

  return (
    <div style={style}>
      <TopBar
        title={ctx.agency.name}
        logoUrl={brand.logoUrl}
        email={user.email}
        actions={
          isOwner ? (
            <Link href={`/agency/${agencyId}/settings`} className="rounded-md border border-line px-3 py-1.5 hover:bg-canvas">
              Settings
            </Link>
          ) : null
        }
      />
      <main className="mx-auto max-w-6xl space-y-10 px-4 py-8">
        {ctx.role === "platform_admin" ? (
          <p className="rounded-md bg-amber-50 px-4 py-2 text-sm text-amber-800">
            You're viewing this agency as super admin.
          </p>
        ) : null}

        <section>
          <PageHeader title="Client accounts" subtitle="Each client business gets its own sub-account with separate data." />
          <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
            <div>
              {subs.length === 0 ? (
                <EmptyState title="No client accounts yet">Add your first client on the right.</EmptyState>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {subs.map((s) => (
                    <Link key={s.id} href={`/s/${s.id}`}>
                      <Card className="hover:border-brand">
                        <p className="font-medium">{s.name}</p>
                        <p className="text-sm text-muted">Open →</p>
                      </Card>
                    </Link>
                  ))}
                </div>
              )}
            </div>
            <Card className="h-fit">
              <h2 className="mb-4 font-semibold">Add a client account</h2>
              <ActionForm action={createSubAccountAction.bind(null, agencyId)} className="space-y-4">
                <Field label="Business name" name="name" placeholder="Dr. Mehta Clinic" required minLength={2} />
                <Field label="Time zone" name="timezone" defaultValue="Asia/Kolkata" />
                <SubmitButton className="w-full">Create</SubmitButton>
              </ActionForm>
            </Card>
          </div>
        </section>

        <section>
          <PageHeader
            title="Agency team"
            subtitle="Owners manage the agency and its team. Staff can work in every client account."
          />
          <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
            <div>
              <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                {team.map((m) => (
                  <li key={m.userId} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
                    <div>
                      <p className="font-medium">
                        {m.name ?? m.email}
                        {m.userId === ctx.userId ? <span className="text-muted"> (you)</span> : null}
                      </p>
                      <p className="text-xs text-muted">{m.email}</p>
                    </div>
                    {isOwner ? (
                      <div className="flex items-start gap-2">
                        <ActionForm action={setAgencyRoleAction.bind(null, agencyId, m.userId)}>
                          <AutoSubmitSelect name="role" defaultValue={m.role} aria-label="Role" className={`${inputClass} py-1 text-xs`}>
                            <option value="owner">Owner</option>
                            <option value="staff">Staff</option>
                          </AutoSubmitSelect>
                        </ActionForm>
                        <ActionForm action={removeAgencyMemberAction.bind(null, agencyId, m.userId)}>
                          <SubmitButton variant="danger" small>
                            Remove
                          </SubmitButton>
                        </ActionForm>
                      </div>
                    ) : (
                      <span className="text-muted">{roleLabel(m.role)}</span>
                    )}
                  </li>
                ))}
              </ul>
              <PendingInvites invites={invites} path={path} canManage={isOwner} />
            </div>
            {isOwner ? (
              <Card className="h-fit">
                <h2 className="mb-1 font-semibold">Invite to the agency</h2>
                <p className="mb-4 text-sm text-muted">You'll get a link to send them. They sign in with this email to join.</p>
                <ActionForm action={inviteAgencyMemberAction.bind(null, agencyId)} className="space-y-4" resetOnSuccess>
                  <Field label="Email" name="email" type="email" required />
                  <label className="block text-sm">
                    <span className="mb-1 block font-medium">Role</span>
                    <select name="role" defaultValue="staff" className={`${inputClass} w-full`}>
                      <option value="staff">Staff</option>
                      <option value="owner">Owner</option>
                    </select>
                  </label>
                  <SubmitButton className="w-full">Create invite link</SubmitButton>
                </ActionForm>
              </Card>
            ) : null}
          </div>
        </section>
      </main>
    </div>
  );
}
