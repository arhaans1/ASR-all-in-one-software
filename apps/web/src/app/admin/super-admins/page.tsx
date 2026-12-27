import { formatPhone, isPlatformOwner, listSuperAdminInvites, listSuperAdmins } from "@asr/core";
import { notFound } from "next/navigation";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { InvitePhoneField } from "@/components/invite-phone-field";
import { AppShell } from "@/components/shell/app-shell";
import { Badge, Card, Field, formatDate, PageHeader, table } from "@/components/ui";
import { asSuperAdmin } from "@/lib/session";
import { addSuperAdminAction, cancelSuperAdminInviteAction, removeSuperAdminAction, resendSuperAdminInviteAction } from "../actions";

export const metadata = { title: "Super admins" };

/** The platform's super admins (platform_admins with role owner). Only super admins see this page. */
export default async function SuperAdminsPage() {
  const data = await asSuperAdmin(async (tx, user) => {
    if (!(await isPlatformOwner(tx))) return null;
    return { admins: await listSuperAdmins(tx), invites: await listSuperAdminInvites(tx), me: user.sub };
  });
  if (!data) notFound();
  const { admins, invites, me } = data;
  const last = admins.length <= 1;

  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Super admin" }} currentHref="/admin">
      <Link href="/admin" className="mb-4 inline-block text-sm text-muted hover:underline">
        ← All agencies
      </Link>
      <PageHeader title="Super admins" description="Super admins manage every agency, the support team, plans, revenue and the platform's settings. Add only people you trust completely." />
      <div className={table.wrap}>
        <table className={table.table}>
          <thead className={table.head}>
            <tr>
              <th className={table.th}>Name</th>
              <th className={table.th}>Email</th>
              <th className={table.th}>Added</th>
              <th className={table.th} />
            </tr>
          </thead>
          <tbody>
            {admins.map((a) => (
              <tr key={a.userId} className={table.row} data-testid="super-admin-row">
                <td className={table.td}>
                  {a.name || "—"} {a.userId === me ? <Badge>You</Badge> : null}
                </td>
                <td className={table.td}>{a.email}</td>
                <td className={table.td}>{formatDate(a.addedAt)}</td>
                <td className={`${table.td} text-right`}>
                  {last ? (
                    <span className="text-xs text-muted">The last super admin can&apos;t be removed</span>
                  ) : (
                    <ConfirmDialog
                      trigger="Remove"
                      triggerVariant="ghost"
                      triggerSize="sm"
                      title={a.userId === me ? "Remove yourself as a super admin?" : `Remove ${a.name || a.email}?`}
                      description={
                        a.userId === me
                          ? "You lose the super admin panel straight away. Your agency memberships stay as they are."
                          : "They lose the super admin panel and the support inbox. Their agency memberships stay as they are."
                      }
                      action={removeSuperAdminAction.bind(null, a.userId)}
                      confirmLabel="Remove"
                    />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {invites.length > 0 ? (
        <section className="mt-8">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-ink">
            Pending invitations <Badge>{invites.length}</Badge>
          </h2>
          <ul className="divide-y divide-line rounded-xl border border-line bg-surface shadow-xs">
            {invites.map((i) => (
              <li key={i.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3" data-testid="super-admin-invite">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink">{i.email}</p>
                  {i.phone ? <p className="truncate text-xs text-muted">{formatPhone(i.phone)}</p> : null}
                  <p className="mt-1 text-xs text-muted">
                    {i.invitedBy ? `Invited by ${i.invitedBy} · ` : ""}
                    {i.expired ? <Badge tone="danger">Link expired</Badge> : `expires ${formatDate(i.expiresAt)}`}
                  </p>
                </div>
                <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-start">
                  <ActionForm action={resendSuperAdminInviteAction.bind(null, i.id)} className="sm:max-w-sm">
                    <SubmitButton variant="secondary" size="sm">
                      Resend
                    </SubmitButton>
                  </ActionForm>
                  <ConfirmDialog
                    trigger="Cancel invite"
                    triggerClassName="text-danger hover:text-danger"
                    title="Cancel this invitation?"
                    description={`${i.email}'s link stops working. You can invite them again later.`}
                    action={cancelSuperAdminInviteAction.bind(null, i.id)}
                    confirmLabel="Cancel invite"
                  />
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <Card className="mt-6 max-w-2xl p-5">
        <h2 className="mb-1 font-medium text-ink">Add a super admin</h2>
        <p className="mb-3 text-sm text-muted">
          If they already have a team account they&apos;re added straight away. If not, they get an email invitation to create one with this
          address; it works for 7 days.
        </p>
        <ActionForm action={addSuperAdminAction} resetOnSuccess className="space-y-4">
          <Field label="Email" name="email" type="email" required />
          <InvitePhoneField help="Once they accept, they can sign in with a WhatsApp code sent to this number. If they already have an account, it's added to their profile and they confirm it themselves before it signs them in." />
          <SubmitButton>Add</SubmitButton>
        </ActionForm>
      </Card>
    </AppShell>
  );
}
