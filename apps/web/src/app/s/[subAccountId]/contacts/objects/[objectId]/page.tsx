import { canManage, formatCustomValue, getCustomObject, listObjectRecords, objectFieldDefs } from "@asr/core";
import { ArrowLeft, Boxes, Download, Search } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { notFound } from "next/navigation";
import { CustomFieldInput } from "@/components/custom-field-input";
import { FormDialog } from "@/components/form-dialog";
import { ButtonLink, buttonClass, Card, CardBody, CardHeader, EmptyState, Field, Input, PageHeader, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { createRecordAction, updateObjectAction } from "../actions";
import { DeleteObjectButton, ObjectFieldsEditor } from "../object-buttons";
import { ImportRecords } from "../import-records";
import { ObjectFields } from "../object-fields";

export const metadata = { title: "Custom object" };

export default async function ObjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string; objectId: string }>;
  searchParams: Promise<{ q?: string; fields?: string }>;
}) {
  const { subAccountId, objectId } = await params;
  const { q = "", fields: openFields } = await searchParams;
  const ctx = await requireModule(subAccountId, "contacts");
  const admin = canManage(ctx.level);
  const can = (key: string) => ctx.level === "platform_admin" || ctx.permissions.includes(key);
  const data = await asUser(async (tx) => {
    const object = await getCustomObject(tx, subAccountId, objectId);
    if (!object) return null;
    return { object, records: await listObjectRecords(tx, subAccountId, object.id, { q }) };
  });
  if (!data) notFound();
  const { object: o, records } = data;
  const defs = objectFieldDefs(o.fields);
  const columns = defs.slice(0, 3);
  const base = `/s/${subAccountId}/contacts/objects`;

  const addButton = can("contacts.create") ? (
    <FormDialog trigger={`Add ${o.name.toLowerCase()}`} title={`Add ${o.name.toLowerCase()}`} action={createRecordAction.bind(null, subAccountId, o.id)} submitLabel="Add" wide>
      <Field label={o.primaryLabel} name="name" required maxLength={200} autoFocus />
      {defs.length ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {defs.map((d) => (
            <CustomFieldInput key={d.key} def={d} value={undefined} />
          ))}
        </div>
      ) : null}
    </FormDialog>
  ) : null;

  return (
    <>
      <PageHeader
        eyebrow={
          <Link href={base} className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft className="size-3" /> Custom objects
          </Link>
        }
        title={o.pluralName}
        description={o.description ?? undefined}
        actions={
          <>
            {admin ? (
              <FormDialog trigger="Edit" triggerVariant="secondary" plusIcon={false} title={`Edit ${o.pluralName}`} action={updateObjectAction.bind(null, subAccountId, o.id)} submitLabel="Save" successMessage="Saved." wide>
                <ObjectFields object={o} />
              </FormDialog>
            ) : null}
            {admin ? <DeleteObjectButton subAccountId={subAccountId} objectId={o.id} name={o.pluralName} records={records.length} /> : null}
            {records.length ? (
              <a href={`/s/${subAccountId}/contacts/objects/${o.id}/export`} className={buttonClass("secondary")} download>
                <Download /> Export CSV
              </a>
            ) : null}
            {can("contacts.create") ? <ImportRecords subAccountId={subAccountId} objectId={o.id} pluralName={o.pluralName} primaryLabel={o.primaryLabel} fieldLabels={defs.map((d) => d.label)} /> : null}
            {addButton}
          </>
        }
      />

      {admin ? (
        <Card className="mb-6">
          <details open={Boolean(openFields) || o.fields.length === 0}>
            <summary className="cursor-pointer list-none">
              <CardHeader title={`Fields (${o.fields.length + 1})`} description={`${o.primaryLabel}${o.fields.length ? `, ${o.fields.map((f) => f.label).join(", ")}` : ""}. Click to change.`} />
            </summary>
            <CardBody>
              <ObjectFieldsEditor subAccountId={subAccountId} objectId={o.id} fields={o.fields} />
            </CardBody>
          </details>
        </Card>
      ) : null}

      <form className="mb-4 flex max-w-sm items-center gap-2" role="search">
        <Input name="q" defaultValue={q} placeholder={`Search ${o.pluralName.toLowerCase()}`} aria-label={`Search ${o.pluralName}`} />
      </form>
      {records.length === 0 ? (
        q ? (
          <EmptyState icon={Search} title="Nothing matches" action={<ButtonLink href={`${base}/${o.id}`} variant="secondary">Clear search</ButtonLink>}>
            Try another {o.primaryLabel.toLowerCase()}.
          </EmptyState>
        ) : (
          <EmptyState icon={Boxes} title={`No ${o.pluralName.toLowerCase()} yet`} action={addButton}>
            Add one, then link it to the contacts it belongs to.
          </EmptyState>
        )
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>{o.primaryLabel}</th>
                {columns.map((c) => (
                  <th key={c.key} className={table.th}>
                    {c.label}
                  </th>
                ))}
                <th className={`${table.th} text-right`}>Contacts</th>
              </tr>
            </thead>
            <tbody>
              {records.map((r) => (
                <tr data-click-row="" key={r.id} className={table.row}>
                  <td className={table.td}>
                    <RowLink href={`${base}/${o.id}/${r.id}`} className="font-medium text-ink hover:text-brand hover:underline">
                      {r.name}
                    </RowLink>
                  </td>
                  {columns.map((c) => (
                    <td key={c.key} className={`${table.td} text-muted`}>
                      {formatCustomValue(c, r.values[c.key]) || "—"}
                    </td>
                  ))}
                  <td className={`${table.td} text-right tabular-nums`}>{r.contacts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
