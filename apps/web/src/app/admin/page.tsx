import { isPlatformOwner, listAllAgencies, mySupportGrants, planOf, platformEmailUsage, PLAN_KEYS, PLANS } from "@asr/core";
import { ActionForm, AutoSubmitSelect, SubmitButton } from "@/components/action-form";
import Link from "next/link";
import { FormDialog } from "@/components/form-dialog";
import { buttonClass } from "@/components/ui/button";
import { AppShell } from "@/components/shell/app-shell";
import { homeSections } from "@/components/shell/home-sections";
import { Badge, Card, Field, formatDate, inputClass, PageHeader, table } from "@/components/ui";
import { asUser, requireSuperAdmin } from "@/lib/session";
import { createAgencyWithOwnerAction, ownerCloseAction, ownerOpenAction, sendTestEmailAction, setAgencyPlanAction } from "./actions";

export const metadata = { title: "Super admin" };

export default async function AdminPage() {
  await requireSuperAdmin();
  const [agencies, grants, owner, emailUse] = await asUser(async (tx) => [await listAllAgencies(tx), await mySupportGrants(tx), await isPlatformOwner(tx), await platformEmailUsage(tx)] as const);
  const openNow = new Set(grants.filter((g) => !g.sub_account_id).map((g) => g.agency_id));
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
          {owner ? (
            <>
              <Link href="/admin/revenue" className={buttonClass("secondary")}>
                Platform revenue
              </Link>
              <Link href="/admin/gst" className={buttonClass("secondary")}>
                GST invoices
              </Link>
            </>
          ) : null}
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
      <Card className="mb-6">
        <div className="border-b border-line px-5 py-3">
          <p className="text-sm font-semibold text-ink">{owner ? "Your open visits and support access" : "Your support access"}</p>
          <p className="text-xs text-muted">
            {owner
              ? "As the platform owner you can open any agency below. Each visit lasts 4 hours and is recorded in that agency's Activity under your name, with everything you change."
              : "Platform staff see an agency's data only while it has given you access (Agency → Support access). Agency names and plans stay visible here."}
          </p>
        </div>
        {grants.length === 0 ? (
          <p className="px-5 py-3 text-sm text-muted">{owner ? "No open visits right now." : "No agency has given you access right now."}</p>
        ) : (
          <ul className="divide-y divide-line">
            {grants.map((g) => (
              <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-sm">
                <Link href={g.sub_account_id ? `/s/${g.sub_account_id}` : `/agency/${g.agency_id}`} className="font-medium text-ink hover:underline">
                  {g.agency_name}
                  {g.sub_account_name ? ` · ${g.sub_account_name}` : " (whole agency)"}
                </Link>
                <span className="flex items-center gap-2 text-xs text-muted">
                  {g.kind === "owner_visit" ? <Badge tone="neutral">Owner visit</Badge> : null}
                  until {formatDate(new Date(g.expires_at))}
                  {g.reason && g.kind !== "owner_visit" ? ` · ${g.reason}` : ""}
                  {g.kind === "owner_visit" ? (
                    <ActionForm action={ownerCloseAction.bind(null, g.id)} successMessage="Visit ended.">
                      <SubmitButton variant="secondary" size="sm">End visit</SubmitButton>
                    </ActionForm>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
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
              <th className={table.th} title="Built-in (Amazon SES) emails sent this month, against the plan's allowance">Emails this month</th>
              <th className={table.th}>Created</th>
            </tr>
          </thead>
          <tbody>
            {agencies.map((a) => (
              <tr key={a.id} className={table.row}>
                <td className={table.td}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/agency/${a.id}`} className="font-medium text-ink hover:underline">
                      {a.name}
                    </Link>
                    {owner && !openNow.has(a.id) ? (
                      <ActionForm action={ownerOpenAction.bind(null, a.id)}>
                        <SubmitButton variant="secondary" size="sm">Open</SubmitButton>
                      </ActionForm>
                    ) : null}
                  </div>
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
                <td className={table.td}>
                  {owner ? (
                    <Link href={`/admin/agencies/${a.id}`} className="font-medium text-brand hover:underline" title="See and open its client accounts">
                      {a.subAccounts}
                    </Link>
                  ) : (
                    a.subAccounts
                  )}
                </td>
                <td className={table.td}>{a.members === 0 ? <Badge tone="warning">Owner not joined yet</Badge> : a.members}</td>
                <td className={`${table.td} tabular-nums`}>
                  {(() => {
                    const sent = emailUse.get(a.id)?.sent ?? 0;
                    const allowance = planOf(a.plan).email;
                    return (
                      <span className={allowance !== null && sent >= allowance ? "text-danger" : undefined}>
                        {sent.toLocaleString("en-IN")}
                        <span className="text-muted"> / {allowance === null ? "∞" : allowance.toLocaleString("en-IN")}</span>
                      </span>
                    );
                  })()}
                </td>
                <td className={`${table.td} text-muted`}>{formatDate(a.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AppShell>
  );
}
