import { listCompanies } from "@asr/core";
import { ArrowLeft, Building2, Search } from "lucide-react";
import { RowLink } from "@/components/row-link";
import { FormDialog } from "@/components/form-dialog";
import { ButtonLink, EmptyState, Input, PageHeader, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { createCompanyAction } from "./actions";
import { FromContactsButton } from "./company-buttons";
import { CompanyFields } from "./company-fields";

export const metadata = { title: "Companies" };

/** The businesses the account's contacts work at. */
export default async function CompaniesPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ q?: string }> }) {
  const { subAccountId } = await params;
  const { q = "" } = await searchParams;
  const ctx = await requireModule(subAccountId, "contacts");
  const can = (key: string) => ctx.level === "platform_admin" || ctx.permissions.includes(key);
  const canCreate = can("contacts.create");
  const rows = await asUser((tx) => listCompanies(tx, subAccountId, { q }));
  const base = `/s/${subAccountId}/contacts`;

  const addButton = canCreate ? (
    <FormDialog trigger="Add company" title="Add company" description="Contacts whose company name matches are linked to it." action={createCompanyAction.bind(null, subAccountId)} submitLabel="Add company" wide>
      <CompanyFields autoFocus />
    </FormDialog>
  ) : null;

  return (
    <>
      <PageHeader
        title="Companies"
        description="The businesses your contacts work at. A contact's company name links it to the company of that name."
        actions={
          <>
            <ButtonLink href={base} variant="ghost">
              <ArrowLeft /> Contacts
            </ButtonLink>
            {canCreate ? <FromContactsButton subAccountId={subAccountId} /> : null}
            {addButton}
          </>
        }
      />
      <form className="mb-4 flex max-w-sm items-center gap-2" role="search">
        <Input name="q" defaultValue={q} placeholder="Search companies" aria-label="Search companies" />
      </form>
      {rows.length === 0 ? (
        q ? (
          <EmptyState icon={Search} title="No companies match" action={<ButtonLink href={`${base}/companies`} variant="secondary">Clear search</ButtonLink>}>
            Try another name, website or industry.
          </EmptyState>
        ) : (
          <EmptyState icon={Building2} title="No companies yet" action={addButton}>
            Add a company, or use “Add from contacts” to make one for each company name already on your contacts.
          </EmptyState>
        )
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Company</th>
                <th className={table.th}>Industry</th>
                <th className={`${table.th} text-right`}>Contacts</th>
                <th className={`${table.th} text-right`}>Open deals</th>
                <th className={table.th}>Owner</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr data-click-row="" key={c.id} className={table.row}>
                  <td className={table.td}>
                    <RowLink href={`${base}/companies/${c.id}`} className="font-medium text-ink hover:text-brand hover:underline">
                      {c.name}
                    </RowLink>
                    {c.website ? <p className="text-xs text-muted">{c.website.replace(/^https?:\/\//, "")}</p> : null}
                  </td>
                  <td className={`${table.td} text-muted`}>{c.industry ?? "—"}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{c.contacts}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{c.openDeals}</td>
                  <td className={`${table.td} text-muted`}>{c.ownerName ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
