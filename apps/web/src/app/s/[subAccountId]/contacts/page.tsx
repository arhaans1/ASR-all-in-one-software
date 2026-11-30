import { contactDisplayName, listContacts } from "@asr/core";
import { ChevronLeft, ChevronRight, Search, Users } from "lucide-react";
import Link from "next/link";
import { FormDialog } from "@/components/form-dialog";
import { Avatar, Badge, ButtonLink, EmptyState, formatDate, Input, PageHeader, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { createContactAction } from "./actions";
import { ContactFields } from "./contact-fields";

export const metadata = { title: "Contacts" };
const PAGE_SIZE = 50;

export default async function ContactsPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const { subAccountId } = await params;
  const { q = "", page = "1" } = await searchParams;
  await requireModule(subAccountId, "contacts");
  const pageNum = Math.max(1, Number.parseInt(page, 10) || 1);
  const result = await asUser((tx) => listContacts(tx, subAccountId, { q, limit: PAGE_SIZE, offset: (pageNum - 1) * PAGE_SIZE }));
  const lastPage = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
  const pageHref = (p: number) => `?${new URLSearchParams({ ...(q ? { q } : {}), page: String(p) })}`;
  const from = result.total === 0 ? 0 : (pageNum - 1) * PAGE_SIZE + 1;
  const to = Math.min(pageNum * PAGE_SIZE, result.total);

  const addButton = (
    <FormDialog
      trigger="Add contact"
      title="Add contact"
      description="A name, email or phone is enough to start."
      action={createContactAction.bind(null, subAccountId)}
      submitLabel="Add contact"
      successMessage="Contact added."
    >
      <ContactFields autoFocus />
    </FormDialog>
  );

  return (
    <>
      <PageHeader title="Contacts" description={`${result.total.toLocaleString("en-IN")} people in this account`} actions={addButton} />

      <form className="relative mb-4 max-w-md">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
        <Input name="q" defaultValue={q} placeholder="Search name, email, phone or company" className="pl-9" aria-label="Search contacts" />
      </form>

      {result.rows.length === 0 ? (
        q ? (
          <EmptyState icon={Search} title="No contacts match your search" action={<ButtonLink href="?" variant="secondary">Clear search</ButtonLink>}>
            Try a different name, email or phone number.
          </EmptyState>
        ) : (
          <EmptyState icon={Users} title="No contacts yet" action={addButton}>
            Add your first contact, or import them later from a spreadsheet.
          </EmptyState>
        )
      ) : (
        <>
          <div className={table.wrap}>
            <table className={table.table}>
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>Name</th>
                  <th className={`${table.th} hidden md:table-cell`}>Email</th>
                  <th className={`${table.th} hidden lg:table-cell`}>Phone</th>
                  <th className={`${table.th} hidden sm:table-cell`}>Tags</th>
                  <th className={`${table.th} hidden xl:table-cell`}>Added</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((c) => {
                  const name = contactDisplayName(c);
                  return (
                    <tr key={c.id} className={`${table.row} relative`}>
                      <td className={table.td}>
                        <div className="flex items-center gap-3">
                          <Avatar name={name} />
                          <div className="min-w-0">
                            <Link href={`/s/${subAccountId}/contacts/${c.id}`} className="font-medium text-ink after:absolute after:inset-0 hover:underline">
                              {name}
                            </Link>
                            <p className="truncate text-xs text-muted">{c.companyName ?? c.email ?? c.phone ?? ""}</p>
                          </div>
                        </div>
                      </td>
                      <td className={`${table.td} hidden text-muted md:table-cell`}>{c.email}</td>
                      <td className={`${table.td} hidden text-muted lg:table-cell`}>{c.phone}</td>
                      <td className={`${table.td} hidden sm:table-cell`}>
                        <div className="flex flex-wrap gap-1">
                          {c.tags.slice(0, 3).map((tag) => (
                            <Badge key={tag}>{tag}</Badge>
                          ))}
                          {c.tags.length > 3 ? <Badge>+{c.tags.length - 3}</Badge> : null}
                        </div>
                      </td>
                      <td className={`${table.td} hidden text-muted xl:table-cell`}>{formatDate(c.createdAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="mt-4 flex items-center justify-between text-sm text-muted">
            <span>
              {from}–{to} of {result.total.toLocaleString("en-IN")}
            </span>
            {lastPage > 1 ? (
              <div className="flex gap-2">
                <ButtonLink href={pageHref(pageNum - 1)} variant="secondary" size="sm" aria-disabled={pageNum <= 1} className={pageNum <= 1 ? "pointer-events-none opacity-50" : ""}>
                  <ChevronLeft /> Previous
                </ButtonLink>
                <ButtonLink href={pageHref(pageNum + 1)} variant="secondary" size="sm" aria-disabled={pageNum >= lastPage} className={pageNum >= lastPage ? "pointer-events-none opacity-50" : ""}>
                  Next <ChevronRight />
                </ButtonLink>
              </div>
            ) : null}
          </div>
        </>
      )}
    </>
  );
}
