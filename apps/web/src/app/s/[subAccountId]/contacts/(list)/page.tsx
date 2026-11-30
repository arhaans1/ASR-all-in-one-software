import { canManage, contactDisplayName, listContacts, listCustomFields, listTags } from "@asr/core";
import { ChevronLeft, ChevronRight, Download, Search, SlidersHorizontal, Upload, Users } from "lucide-react";
import { FormDialog } from "@/components/form-dialog";
import { buttonClass, ButtonLink, EmptyState, formatDate, Input, PageHeader } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { createContactAction } from "../actions";
import { ContactFields } from "../contact-fields";
import { ContactsTable } from "./contacts-table";
import { TagFilter } from "./tag-filter";

export const metadata = { title: "Contacts" };
const PAGE_SIZE = 50;

export default async function ContactsPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<{ q?: string; tag?: string; page?: string }>;
}) {
  const { subAccountId } = await params;
  const { q = "", tag = "", page = "1" } = await searchParams;
  const ctx = await requireModule(subAccountId, "contacts");
  const manager = canManage(ctx.level);
  const pageNum = Math.max(1, Number.parseInt(page, 10) || 1);
  const { result, tags, fields } = await asUser(async (tx) => ({
    result: await listContacts(tx, subAccountId, { q, tag, limit: PAGE_SIZE, offset: (pageNum - 1) * PAGE_SIZE }),
    tags: await listTags(tx, subAccountId),
    fields: await listCustomFields(tx, subAccountId),
  }));
  const base = `/s/${subAccountId}/contacts`;
  const filters = { ...(q ? { q } : {}), ...(tag ? { tag } : {}) };
  const lastPage = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
  const pageHref = (p: number) => `?${new URLSearchParams({ ...filters, page: String(p) })}`;
  const from = result.total === 0 ? 0 : (pageNum - 1) * PAGE_SIZE + 1;
  const to = Math.min(pageNum * PAGE_SIZE, result.total);
  const filtered = Boolean(q || tag);

  const addButton = (
    <FormDialog
      trigger="Add contact"
      title="Add contact"
      description="A name, email or phone is enough to start."
      action={createContactAction.bind(null, subAccountId)}
      submitLabel="Add contact"
      successMessage="Contact added."
    >
      <ContactFields autoFocus customFields={fields} />
    </FormDialog>
  );

  return (
    <>
      <PageHeader
        title="Contacts"
        description={`${result.total.toLocaleString("en-IN")} ${filtered ? "matching" : "people in this account"}`}
        actions={
          <>
            {manager ? (
              <ButtonLink href={`${base}/fields`} variant="ghost" size="md">
                <SlidersHorizontal /> Custom fields
              </ButtonLink>
            ) : null}
            <ButtonLink href={`${base}/import`} variant="secondary">
              <Upload /> Import
            </ButtonLink>
            <a href={`${base}/export?${new URLSearchParams(filters)}`} className={buttonClass("secondary")} download>
              <Download /> Export
            </a>
            {addButton}
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <form className="relative w-full max-w-md flex-1">
          {tag ? <input type="hidden" name="tag" value={tag} /> : null}
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
          <Input name="q" defaultValue={q} placeholder="Search name, email, phone or company" className="pl-9" aria-label="Search contacts" />
        </form>
        <TagFilter tags={tags} current={tag} q={q} />
        {filtered ? (
          <ButtonLink href={base} variant="ghost" size="sm">
            Clear filters
          </ButtonLink>
        ) : null}
      </div>

      {result.rows.length === 0 ? (
        filtered ? (
          <EmptyState icon={Search} title="No contacts match" action={<ButtonLink href={base} variant="secondary">Clear filters</ButtonLink>}>
            Try a different search or tag.
          </EmptyState>
        ) : (
          <EmptyState
            icon={Users}
            title="No contacts yet"
            action={
              <div className="flex gap-2">
                {addButton}
                <ButtonLink href={`${base}/import`} variant="secondary">
                  <Upload /> Import a spreadsheet
                </ButtonLink>
              </div>
            }
          >
            Add contacts one by one, or import them from a CSV file.
          </EmptyState>
        )
      ) : (
        <>
          <ContactsTable
            subAccountId={subAccountId}
            canDelete={manager}
            knownTags={tags.map((t) => t.tag)}
            rows={result.rows.map((c) => ({
              id: c.id,
              name: contactDisplayName(c),
              subtitle: c.companyName ?? c.email ?? c.phone ?? "",
              email: c.email,
              phone: c.phone,
              tags: c.tags,
              added: formatDate(c.createdAt),
            }))}
          />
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
