import { isPlatformOwner, listAllAgencies, ownerAgencySubAccounts, platformAgencyId } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { AppShell } from "@/components/shell/app-shell";
import { Badge, EmptyState, formatDate, PageHeader, table } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { asSuperAdmin } from "@/lib/session";
import { Building2 } from "lucide-react";
import { ownerOpenAction, setPlatformAgencyAction } from "../../actions";
import { accountHome } from "@/lib/account-home";

export const metadata = { title: "Agency · Super admin" };

/** Platform owner: one agency's client accounts, each with Open (a logged 4-hour owner visit to just that account). */
export default async function AdminAgencyPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const data = await asSuperAdmin(async (tx) => {
    if (!(await isPlatformOwner(tx))) return null;
    const agency = (await listAllAgencies(tx)).find((a) => a.id === agencyId);
    return agency ? { agency, subs: await ownerAgencySubAccounts(tx, agencyId), isPlatform: (await platformAgencyId(tx)) === agencyId } : null;
  });
  if (!data) notFound();
  const { agency, subs, isPlatform } = data;

  return (
    <AppShell sections="home" current={{ name: "ASR All-in-One", subtitle: "Super admin" }} currentHref="/admin">
      <PageHeader
        title={agency.name}
        description={`${agency.subAccounts} client account${agency.subAccounts === 1 ? "" : "s"} · ${agency.members} in the team. Opening an account starts a 4-hour visit, logged with you as the person who opened it.`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href="/admin" className={buttonClass("secondary")}>
              All agencies
            </Link>
            <ActionForm action={setPlatformAgencyAction.bind(null, agencyId, !isPlatform)}>
              <SubmitButton variant="secondary">{isPlatform ? "Unmark as platform agency" : "Mark as platform agency"}</SubmitButton>
            </ActionForm>
            <ActionForm action={ownerOpenAction.bind(null, agencyId)}>
              <SubmitButton>Open the agency</SubmitButton>
            </ActionForm>
          </div>
        }
      />
      {isPlatform ? (
        <p className="mb-4 text-sm text-muted">
          <Badge tone="brand">Platform agency</Badge> This is ASR Media Pro's own agency: its sign-in emails always use ASR Media Pro's name and logo, from noreply@asrmediapro.com, even if it has its own app domain.
        </p>
      ) : null}
      {subs.length === 0 ? (
        <EmptyState icon={Building2} title="No client accounts yet">
          This agency hasn't added a client account.
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Client account</th>
                <th className={table.th}>Kind</th>
                <th className={table.th}>Created</th>
                <th className={table.th}></th>
              </tr>
            </thead>
            <tbody>
              {subs.map((s) => (
                <tr key={s.id} className={table.row}>
                  <td className={`${table.td} font-medium text-ink`}>{s.name}</td>
                  <td className={table.td}>{s.kind === "internal" ? <Badge tone="brand">Agency's own</Badge> : <Badge>Client</Badge>}</td>
                  <td className={`${table.td} text-muted`}>{formatDate(s.createdAt)}</td>
                  <td className={`${table.td} text-right`}>
                    {s.visiting ? (
                      <Link href={accountHome(s.id)} className={buttonClass("secondary", "sm")}>
                        Go to account
                      </Link>
                    ) : (
                      <ActionForm action={ownerOpenAction.bind(null, agencyId)}>
                        <input type="hidden" name="subAccountId" value={s.id} />
                        <SubmitButton variant="secondary" size="sm">
                          Open
                        </SubmitButton>
                      </ActionForm>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </AppShell>
  );
}
