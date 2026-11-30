import { contactDisplayName, listContacts } from "@asr/core";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, EmptyState, Field, inputClass, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { createContactAction } from "./actions";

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
  const result = await asUser((tx) =>
    listContacts(tx, subAccountId, { q, limit: PAGE_SIZE, offset: (pageNum - 1) * PAGE_SIZE }),
  );
  const lastPage = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
  const pageHref = (p: number) => `?${new URLSearchParams({ ...(q ? { q } : {}), page: String(p) })}`;

  return (
    <>
      <PageHeader title="Contacts" subtitle={`${result.total.toLocaleString("en-IN")} total`} />
      <div className="grid gap-6 xl:grid-cols-[1fr_320px]">
        <section className="min-w-0">
          <form className="mb-4 flex gap-2">
            <input
              name="q"
              defaultValue={q}
              placeholder="Search name, email, phone or company"
              className={`${inputClass} flex-1`}
            />
            <button className="rounded-md border border-line px-4 text-sm hover:bg-surface">Search</button>
          </form>
          {result.rows.length === 0 ? (
            <EmptyState title={q ? "No contacts match your search" : "No contacts yet"}>
              {q ? "Try a different name, email or phone." : "Add your first contact with the form."}
            </EmptyState>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-line bg-surface">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-line text-muted">
                  <tr>
                    <th className="px-4 py-3 font-medium">Name</th>
                    <th className="px-4 py-3 font-medium">Email</th>
                    <th className="px-4 py-3 font-medium">Phone</th>
                    <th className="px-4 py-3 font-medium">Tags</th>
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((c) => (
                    <tr key={c.id} className="border-b border-line last:border-0 hover:bg-canvas">
                      <td className="px-4 py-3">
                        <Link href={`/s/${subAccountId}/contacts/${c.id}`} className="font-medium hover:underline">
                          {contactDisplayName(c)}
                        </Link>
                        {c.companyName ? <div className="text-xs text-muted">{c.companyName}</div> : null}
                      </td>
                      <td className="px-4 py-3 text-muted">{c.email}</td>
                      <td className="px-4 py-3 text-muted">{c.phone}</td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          {c.tags.map((t) => (
                            <span key={t} className="rounded bg-canvas px-2 py-0.5 text-xs">
                              {t}
                            </span>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {lastPage > 1 ? (
            <div className="mt-4 flex items-center justify-between text-sm">
              {pageNum > 1 ? <Link href={pageHref(pageNum - 1)}>← Previous</Link> : <span />}
              <span className="text-muted">
                Page {pageNum} of {lastPage}
              </span>
              {pageNum < lastPage ? <Link href={pageHref(pageNum + 1)}>Next →</Link> : <span />}
            </div>
          ) : null}
        </section>
        <Card className="h-fit">
          <h2 className="mb-4 font-semibold">Add contact</h2>
          <ActionForm
            action={createContactAction.bind(null, subAccountId)}
            className="space-y-3"
            resetOnSuccess
            successMessage="Contact added."
          >
            <div className="grid grid-cols-2 gap-3">
              <Field label="First name" name="firstName" />
              <Field label="Last name" name="lastName" />
            </div>
            <Field label="Email" name="email" type="email" />
            <Field label="Phone" name="phone" type="tel" placeholder="+91…" />
            <Field label="Company" name="companyName" />
            <Field label="Tags (comma separated)" name="tags" placeholder="lead, webinar" />
            <Field label="Source" name="source" placeholder="Meta ads" />
            <SubmitButton className="w-full">Add contact</SubmitButton>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
