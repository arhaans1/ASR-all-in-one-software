import { listAllAgencies, PLAN_KEYS, PLANS } from "@asr/core";
import { ActionForm, AutoSubmitSelect, SubmitButton } from "@/components/action-form";
import Link from "next/link";
import { FormDialog } from "@/components/form-dialog";
import { AppShell } from "@/components/shell/app-shell";
import { homeSections } from "@/components/shell/home-sections";
import { Badge, Card, Field, formatDate, inputClass, PageHeader, table } from "@/components/ui";
import { asUser, requireSuperAdmin } from "@/lib/session";
import { createAgencyWithOwnerAction, sendTestEmailAction, setAgencyPlanAction } from "./actions";

export const metadata = { title: "Super admin" };

export default async function AdminPage() {
  await requireSuperAdmin();
  const agencies = await asUser((tx) => listAllAgencies(tx));
  const totals = {
    agencies: agencies.length,
    clients: agencies.reduce((n, a) => n + a.subAccounts, 0),
    members: agencies.reduce((n, a) => n + a.members, 0),
  };

  return (
    <AppShell sections={homeSections(true)} current={{ name: "ASR All-in-One", subtitle: "Super admin" }} currentHref="/admin">
      <PageHeader
        title="All agencies"
        description="Every agency on the platform."
        actions={
          <div className="flex flex-wrap items-start gap-2">
          <ActionForm action={sendTestEmailAction}>
            <SubmitButton variant="secondary">Send test email</SubmitButton>
          </ActionForm>
          <FormDialog
            trigger="New agency"
            title="New agency"
            description="Creates the agency and an invite link for its owner."
            action={createAgencyWithOwnerAction}
            submitLabel="Create agency"
            keepOpenOnSuccess
          >
            <Field label="Agency name" name="name" required minLength={2} autoFocus />
            <Field
              label="URL name"
              hint="optional"
              name="slug"
              pattern="[a-z0-9][a-z0-9\-]{1,46}[a-z0-9]"
              title="3–48 lowercase letters, numbers or dashes"
            />
            <Field label="Owner's email" name="ownerEmail" type="email" required />
          </FormDialog>
          </div>
        }
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        {[
          ["Agencies", totals.agencies],
          ["Client accounts", totals.clients],
          ["Agency members", totals.members],
        ].map(([label, value]) => (
          <Card key={label as string} className="p-5">
            <p className="text-sm text-muted">{label}</p>
            <p className="mt-1 text-2xl font-semibold tracking-tight text-ink">{value}</p>
          </Card>
        ))}
      </div>
      <div className={table.wrap}>
        <table className={table.table}>
          <thead className={table.head}>
            <tr>
              <th className={table.th}>Agency</th>
              <th className={table.th}>Plan</th>
              <th className={table.th}>Client accounts</th>
              <th className={table.th}>Team</th>
              <th className={table.th}>Created</th>
            </tr>
          </thead>
          <tbody>
            {agencies.map((a) => (
              <tr key={a.id} className={table.row}>
                <td className={table.td}>
                  <Link href={`/agency/${a.id}`} className="font-medium text-ink hover:underline">
                    {a.name}
                  </Link>
                  <div className="text-xs text-muted">{a.slug}</div>
                </td>
                <td className={table.td}>
                  <ActionForm action={setAgencyPlanAction.bind(null, a.id)} successMessage={`Plan updated for ${a.name}.`}>
                    <AutoSubmitSelect name="plan" defaultValue={a.plan} aria-label={`Plan for ${a.name}`} className={`${inputClass} h-8 w-32 py-0`}>
                      {PLAN_KEYS.map((k) => (
                        <option key={k} value={k}>
                          {PLANS[k].label}
                        </option>
                      ))}
                    </AutoSubmitSelect>
                  </ActionForm>
                </td>
                <td className={table.td}>{a.subAccounts}</td>
                <td className={table.td}>{a.members === 0 ? <Badge tone="warning">Owner not joined yet</Badge> : a.members}</td>
                <td className={`${table.td} text-muted`}>{formatDate(a.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AppShell>
  );
}
