import { isPlatformOwner, listSupportStaff } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { addStaffAction, removeStaffAction } from "@/app/support/actions";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { AppShell } from "@/components/shell/app-shell";
import { Badge, Card, Field, PageHeader, SelectField, table } from "@/components/ui";
import { asSupportStaff } from "@/lib/session";

export const metadata = { title: "Support team" };

const ROLES = { owner: "Owner", admin: "Admin", support: "Support" } as const;

/** The support team (platform staff). Only the platform owner adds and removes people. */
export default async function SupportStaffPage() {
  const { staff, owner, me } = await asSupportStaff(async (tx, user) => ({ staff: await listSupportStaff(tx), owner: await isPlatformOwner(tx), me: user.sub }));
  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Support" }} currentHref="/admin/support">
      <nav className="mb-3 text-sm">
        <Link href="/admin/support" className="text-muted hover:underline">
          ← Support inbox
        </Link>
      </nav>
      <PageHeader title="Support team" description="Everyone here answers tickets and chats, gets notified about new ones, and can be assigned." />
      <div className={table.wrap}>
        <table className={table.table}>
          <thead className={table.head}>
            <tr>
              <th className={table.th}>Name</th>
              <th className={table.th}>Email</th>
              <th className={table.th}>Role</th>
              {owner ? <th className={table.th} /> : null}
            </tr>
          </thead>
          <tbody>
            {staff.map((s) => (
              <tr key={s.userId} className={table.row}>
                <td className={table.td}>{s.name}</td>
                <td className={table.td}>{s.email}</td>
                <td className={table.td}>
                  <Badge tone={s.role === "owner" ? "brand" : "neutral"}>{ROLES[s.role]}</Badge>
                </td>
                {owner ? (
                  <td className={`${table.td} text-right`}>
                    {s.role !== "owner" && s.userId !== me ? (
                      <ConfirmDialog trigger="Remove" triggerVariant="ghost" triggerSize="sm" title={`Remove ${s.name}?`} description="They lose access to the super admin panel and the support inbox. Their open tickets go back to nobody." action={removeStaffAction.bind(null, s.userId)} confirmLabel="Remove" />
                    ) : null}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {owner ? (
        <Card className="mt-6 max-w-2xl p-5">
          <h2 className="mb-1 font-medium text-ink">Add someone</h2>
          <p className="mb-3 text-sm text-muted">
            They need to have signed in to the app once. Platform staff can also open the super admin panel, so add only people you trust. Support
            staff help inside an agency only when it gives them support access.
          </p>
          <ActionForm action={addStaffAction} resetOnSuccess className="flex flex-wrap items-end gap-3">
            <Field label="Email" name="email" type="email" required className="min-w-64" />
            <SelectField label="Role" name="role" defaultValue="support">
              <option value="support">Support</option>
              <option value="admin">Admin</option>
            </SelectField>
            <SubmitButton>Add</SubmitButton>
          </ActionForm>
        </Card>
      ) : null}
    </AppShell>
  );
}
