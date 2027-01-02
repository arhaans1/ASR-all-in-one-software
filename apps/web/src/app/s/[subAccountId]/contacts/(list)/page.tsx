import {
  BULK_BUILTIN_FIELDS,
  canManage,
  cleanFilter,
  contactCells,
  contactColumnOptions,
  contactColumnsCookie,
  contactSortCookie,
  contactStages,
  contactDisplayName,
  decodeFilter,
  describeFilter,
  encodeFilter,
  formatCustomValue,
  listAccountPeople,
  listContacts,
  parseContactSort,
  listCustomFields,
  listCustomObjects,
  listPipelinesWithStages,
  listSmartLists,
  listTags,
  listWorkflows,
  manualActionCounts,
  oneByOne,
  parseContactColumns,
  visibleModules,
  type ContactFilter,
} from "@asr/core";
import { formatPhone } from "@asr/core/phone";
import { cookies } from "next/headers";
import { Boxes, Building2, ChevronLeft, ChevronRight, CopyCheck, Download, ListTodo, MoreHorizontal, PhoneCall, Search, SlidersHorizontal, Tags, Upload, Users } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { DropdownItem, DropdownLabel, DropdownMenu, DropdownSeparator } from "@/components/ui/overlay";
import { FormDialog } from "@/components/form-dialog";
import { LiveSearch } from "@/components/live-search";
import { Badge, buttonClass, ButtonLink, EmptyState, formatDate, PageHeader } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { createContactAction } from "../actions";
import { ExistingContact } from "../existing-contact";
import { ContactFields } from "../contact-fields";
import { ColumnsPicker } from "./columns-picker";
import { ContactsTable } from "./contacts-table";
import { FilterBuilder } from "./filter-button";
import { contactsHref } from "./query";
import { RememberList } from "./remember-list";
import { SmartListsBar } from "./smart-lists-bar";
import { TagFilter } from "./tag-filter";

export const metadata = { title: "Contacts" };
const PAGE_SIZE = 50;

export default async function ContactsPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<{ q?: string; tag?: string; page?: string; f?: string; list?: string }>;
}) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const { tag = "", page = "1" } = sp;
  const pageNum = Math.max(1, Number.parseInt(page, 10) || 1);
  // RLS checks each contact, so the contacts with their total and the tag counts load in their own transactions,
  // alongside each other and the access check, which still decides 404 or redirect first.
  const listLoad = startLoading(
    asUser(async (tx) => {
      const lists = await listSmartLists(tx, subAccountId);
      // The open smart list's filters, unless the address has edited ones (`f=`); a search (`q=`) replaces the filters' search.
      const active = sp.list ? (lists.find((l) => l.id === sp.list) ?? null) : null;
      const baseFilter: ContactFilter = sp.f !== undefined ? decodeFilter(sp.f) : (active?.filter ?? {});
      const filter = cleanFilter(sp.q !== undefined ? { ...baseFilter, q: sp.q } : baseFilter);
      // What "Save as smart list" saves: the filters plus the tag dropdown's tag.
      const saveFilter = cleanFilter(tag ? { ...filter, tagsAll: [...(filter.tagsAll ?? []), tag] } : filter);
      const dirty = Boolean(active && encodeFilter(saveFilter) !== encodeFilter(active.filter));
      const query = { ...filter, ...(tag ? { tag } : {}) };
      // A header click's sort, kept in a cookie like the columns (docs/CONTACTS.md "Sort").
      const sort = parseContactSort((await cookies()).get(contactSortCookie(subAccountId))?.value);
      return { lists, active, filter, saveFilter, dirty, query, sort, result: await listContacts(tx, subAccountId, { ...query, sort, limit: PAGE_SIZE, offset: (pageNum - 1) * PAGE_SIZE }) };
    }),
  );
  const tagsLoad = startLoading(asUser((tx) => listTags(tx, subAccountId)));
  const ctx = await requireModule(subAccountId, "contacts");
  const manager = canManage(ctx.level);
  const can = (key: string) => ctx.level === "platform_admin" || ctx.permissions.includes(key);
  const canEdit = can("contacts.edit");
  const canMerge = canEdit && can("contacts.delete");
  const canAskReview = can("reputation.send") && visibleModules(ctx.level, ctx.modules).some((m) => m.key === "reputation");
  const canDeals = visibleModules(ctx.level, ctx.modules).some((m) => m.key === "opportunities");
  const canBroadcast = manager && visibleModules(ctx.level, ctx.modules).some((m) => m.key === "conversations");
  const canEnroll = can("automations.edit") && visibleModules(ctx.level, ctx.modules).some((m) => m.key === "automations");

  const [{ lists, active, filter, saveFilter, dirty, query, sort, result }, tags, { fields, people, workflows, pipelines, manual, objects }] = await Promise.all([
    listLoad(),
    tagsLoad(),
    asUser(async (tx) => {
      const [fields, people, workflows, pipelines, manual, objects] = await oneByOne(
        () => listCustomFields(tx, subAccountId),
        () => listAccountPeople(tx, ctx.agency.id, subAccountId),
        async () => (canEnroll ? (await listWorkflows(tx, subAccountId)).filter((w) => w.status === "active") : null),
        () => (canDeals ? listPipelinesWithStages(tx, subAccountId) : Promise.resolve([])),
        () => manualActionCounts(tx, subAccountId, ctx.userId),
        () => listCustomObjects(tx, subAccountId).catch(() => []),
      );
      return { fields, people, workflows, pipelines, manual, objects };
    }),
  ]);
  const q = filter.q ?? "";
  // "Columns": this person's choice for this account, kept in a cookie (docs/CONTACTS.md "Choose columns").
  const columnOptions = contactColumnOptions(fields);
  const columnKeys = parseContactColumns((await cookies()).get(contactColumnsCookie(subAccountId))?.value, columnOptions);
  const columnLabel = new Map(columnOptions.map((o) => [o.key, o.label]));
  const shownColumns = new Set(columnKeys);
  const fieldDef = new Map(fields.map((f) => [f.key, f]));
  // Lifecycle stage is worked out from payments and deals, so it's only loaded when its column is shown.
  const stages = shownColumns.has("stage") && result.rows.length ? await asUser((tx) => contactStages(tx, subAccountId, result.rows.map((c) => c.id))) : null;

  const base = `/s/${subAccountId}/contacts`;
  const here = contactsHref(base, { list: active?.id, filter, listFilter: active?.filter, tag });
  const lastPage = Math.max(1, Math.ceil(result.total / PAGE_SIZE));
  const pageHref = (p: number) => `${here}${here.includes("?") ? "&" : "?"}page=${p}`;
  const from = result.total === 0 ? 0 : (pageNum - 1) * PAGE_SIZE + 1;
  const to = Math.min(pageNum * PAGE_SIZE, result.total);
  const filtered = Boolean(tag) || Object.keys(filter).length > 0;
  const fieldLabel = new Map(fields.map((f) => [f.key, f.label]));
  const personName = new Map(people.map((p) => [p.userId, p.name]));
  const pipelineName = new Map(pipelines.map((p) => [p.id, p.name]));
  const stageName = new Map(pipelines.flatMap((p) => p.stages.map((s) => [s.id, s.name] as const)));
  const chips = describeFilter(
    { ...filter, q: undefined },
    { field: (k) => fieldLabel.get(k) ?? k, person: (id) => personName.get(id) ?? "someone", pipeline: (id) => pipelineName.get(id) ?? "a pipeline",
      stage: (id) => stageName.get(id) ?? "a stage",
      object: (id) => objects.find((o) => o.id === id)?.name ?? "custom object",
      objectField: (id, key) => {
        const o = objects.find((x) => x.id === id);
        return (key === "$name" ? o?.primaryLabel : o?.fields.find((fd) => fd.key === key)?.label) ?? key;
      },
    },
  );
  const exportParams = new URLSearchParams({ ...(encodeFilter(filter) ? { f: encodeFilter(filter) } : {}), ...(tag ? { tag } : {}) });
  // On an edited smart list, "Clear filters" goes back to the list's own filters; otherwise to all contacts.
  const clearHref = active && dirty ? `${base}?list=${active.id}` : base;

  const addButton = (
    <FormDialog
      trigger="Add contact"
      title="Add contact"
      description="A name, email or phone is enough to start."
      action={createContactAction.bind(null, subAccountId)}
      submitLabel="Add contact"
      successMessage="Contact added."
      discardTitle="Discard this contact?"
    >
      <ContactFields autoFocus customFields={fields} />
      <ExistingContact subAccountId={subAccountId} />
    </FormDialog>
  );

  return (
    <>
      <PageHeader
        title="Contacts"
        description={`${result.total.toLocaleString("en-IN")} ${active && !dirty ? `in ${active.name}` : filtered ? "matching" : "people in this account"}`}
        actions={
          <>
            {manual.all > 0 ? (
              <ButtonLink href={`${base}/manual-actions`} variant="ghost" size="md">
                <PhoneCall /> Manual actions <Badge>{manual.all}</Badge>
              </ButtonLink>
            ) : null}
            <DropdownMenu
              trigger={
                <button type="button" className={buttonClass("secondary")}>
                  <MoreHorizontal /> More
                </button>
              }
            >
              <DropdownLabel>Records</DropdownLabel>
              <DropdownItem asChild>
                <Link href={`${base}/companies`}>
                  <Building2 /> Companies
                </Link>
              </DropdownItem>
              <DropdownItem asChild>
                <Link href={`${base}/objects`}>
                  <Boxes /> Objects
                </Link>
              </DropdownItem>
              <DropdownItem asChild>
                <Link href={`${base}/tasks`}>
                  <ListTodo /> Tasks
                </Link>
              </DropdownItem>
              {canMerge || manager ? (
                <>
                  <DropdownSeparator />
                  <DropdownLabel>Manage</DropdownLabel>
                  {canMerge ? (
                    <DropdownItem asChild>
                      <Link href={`${base}/duplicates`}>
                        <CopyCheck /> Duplicates
                      </Link>
                    </DropdownItem>
                  ) : null}
                  {manager ? (
                    <DropdownItem asChild>
                      <Link href={`${base}/tags`}>
                        <Tags /> Tags
                      </Link>
                    </DropdownItem>
                  ) : null}
                  {manager ? (
                    <DropdownItem asChild>
                      <Link href={`${base}/fields`}>
                        <SlidersHorizontal /> Custom fields
                      </Link>
                    </DropdownItem>
                  ) : null}
                </>
              ) : null}
              <DropdownSeparator />
              <DropdownItem asChild>
                <a href={`${base}/export?${exportParams}`} download>
                  <Download /> Export {filtered ? "these contacts" : "all contacts"}
                </a>
              </DropdownItem>
            </DropdownMenu>
            <ButtonLink href={`${base}/import`} variant="secondary">
              <Upload /> Import
            </ButtonLink>
            {addButton}
          </>
        }
      />

      <SmartListsBar
        subAccountId={subAccountId}
        base={base}
        lists={lists.map((l) => ({ id: l.id, name: l.name, count: l.count }))}
        activeId={active?.id ?? null}
        filter={saveFilter}
        filtered={Object.keys(saveFilter).length > 0}
        dirty={dirty}
        canEdit={canEdit}
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <LiveSearch
          q={q}
          hidden={{
            ...(active ? { list: active.id } : {}),
            ...(sp.f !== undefined || dirty ? { f: encodeFilter({ ...filter, q: undefined }) } : {}),
            ...(tag ? { tag } : {}),
          }}
        />
        <FilterBuilder
          base={base}
          list={active?.id ?? null}
          listFilter={active?.filter ?? null}
          filter={filter}
          tag={tag}
          tags={tags.map((t) => t.tag)}
          fields={fields.map((f) => ({ value: f.key, label: f.label, type: f.type }))}
          people={people.map((p) => ({ value: p.userId, label: p.name }))}
          pipelines={pipelines}
          objects={objects.map((o) => ({ id: o.id, name: o.name, primaryLabel: o.primaryLabel, fields: o.fields.map((fd) => ({ key: fd.key, label: fd.label })) }))}
          subAccountId={subAccountId}
        />
        <ColumnsPicker subAccountId={subAccountId} options={columnOptions} current={columnKeys} />
        <TagFilter tags={tags} current={tag} href={contactsHref(base, { list: active?.id, filter, listFilter: active?.filter })} />
        {filtered ? (
          <ButtonLink href={clearHref} variant="ghost" size="sm">
            Clear filters
          </ButtonLink>
        ) : null}
        {chips.length ? (
          <div className="flex w-full flex-wrap gap-1.5">
            {chips.map((c) => (
              <Badge key={c} tone="brand">
                {c}
              </Badge>
            ))}
          </div>
        ) : null}
      </div>

      {result.rows.length === 0 ? (
        filtered ? (
          <EmptyState icon={Search} title="No contacts match" action={<ButtonLink href={clearHref} variant="secondary">Clear filters</ButtonLink>}>
            Try a different search or filter.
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
          <RememberList
            subAccountId={subAccountId}
            base={here}
            label={active ? active.name : filtered || q ? "filtered contacts" : null}
            query={query}
            total={result.total}
            offset={(pageNum - 1) * PAGE_SIZE}
            ids={result.rows.map((c) => c.id)}
          />
          <ContactsTable
            key={`${here}|${pageNum}|${sort.key}|${sort.desc}`}
            subAccountId={subAccountId}
            canDelete={manager}
            canEdit={canEdit}
            canMerge={canMerge}
            total={result.total}
            query={query}
            people={people.map((p) => ({ value: p.userId, label: p.name }))}
            workflows={workflows ? workflows.map((w) => ({ value: w.id, label: w.name })) : null}
            stages={canDeals && can("opportunities.create") ? pipelines.flatMap((p) => p.stages.map((st) => ({ value: st.id, label: `${p.name} · ${st.name}` }))) : null}
            canAskReview={canAskReview}
            exportHref={`${base}/export?${exportParams}`}
            sort={sort}
            canBroadcast={canBroadcast}
            fields={[
              ...BULK_BUILTIN_FIELDS.map((f) => ({ key: f.key, label: f.label, type: "text", options: [] })),
              ...fields.filter((f) => !f.readOnly).map((f) => ({ key: `cf:${f.key}`, label: f.label, type: f.type, options: f.options })),
            ]}
            knownTags={tags.map((t) => t.tag)}
            columns={columnKeys.map((key) => ({ key, label: columnLabel.get(key) ?? key }))}
            rows={result.rows.map((c) => ({
              id: c.id,
              name: contactDisplayName(c),
              // Under the name: the first of company, email and phone that isn't already a column (no email twice).
              subtitle: (c.waGroupJid && (c.waGroupChannelId ? "WhatsApp group" : "WhatsApp group (off)")) || (!shownColumns.has("company") && c.companyName) || (!shownColumns.has("email") && c.email) || (!shownColumns.has("phone") && c.phone && formatPhone(c.phone)) || "",
              email: c.email,
              phone: c.phone,
              tags: c.tags,
              added: formatDate(c.createdAt),
              cells: contactCells({ ...c, stage: stages?.get(c.id) }, columnKeys, {
                date: (d) => formatDate(d),
                phone: formatPhone,
                owner: (id) => personName.get(id) ?? "",
                custom: (key, value) => {
                  const def = fieldDef.get(key);
                  return def ? formatCustomValue(def, value) : "";
                },
              }),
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
