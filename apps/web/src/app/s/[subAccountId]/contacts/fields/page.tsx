import { canManage, CUSTOM_FIELD_OBJECTS, fieldTypeLabel, listCustomFields, OPTION_FIELD_TYPES, type CustomFieldObject } from "@asr/core";
import { ArrowLeft, Folder, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, cn, EmptyState, Field, Label, PageHeader, Textarea } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { createCustomFieldAction, deleteCustomFieldAction, updateCustomFieldAction } from "../actions";
import { FieldTypeInputs } from "./field-type-inputs";

export const metadata = { title: "Custom fields" };

export default async function CustomFieldsPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string }>;
  searchParams: Promise<{ object?: string }>;
}) {
  const { subAccountId } = await params;
  const object: CustomFieldObject = (await searchParams).object === "opportunity" ? "opportunity" : "contact";
  const ctx = await requireModule(subAccountId, "contacts");
  if (!canManage(ctx.level)) notFound();
  const fields = await asUser((tx) => listCustomFields(tx, subAccountId, object));
  const recordName = object === "contact" ? "contact" : "deal";

  const groups = new Map<string, typeof fields>();
  for (const f of fields) groups.set(f.folder ?? "", [...(groups.get(f.folder ?? "") ?? []), f]);

  const addButton = (
    <FormDialog
      trigger="Add field"
      title={`Add a ${recordName} field`}
      description={object === "contact" ? "It appears on every contact in this account and can be filled in by import." : "It appears on every deal in this account's pipelines."}
      action={createCustomFieldAction.bind(null, subAccountId)}
      submitLabel="Add field"
    >
      <input type="hidden" name="object" value={object} />
      <Field label="Field name" name="label" required maxLength={60} placeholder="Budget, Lead stage, Next call…" autoFocus />
      <FieldTypeInputs />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Folder" hint="optional" name="folder" maxLength={40} placeholder="Qualification" />
        <Field label="Placeholder" hint="optional" name="placeholder" maxLength={100} placeholder="Hint shown when empty" />
      </div>
    </FormDialog>
  );

  return (
    <div className="max-w-3xl">
      <Link href={`/s/${subAccountId}/contacts`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Contacts
      </Link>
      <PageHeader title="Custom fields" description={`Extra details you track at ${ctx.subAccount.name}.`} actions={addButton} />

      <nav className="mb-4 inline-flex rounded-lg bg-surface-muted p-1 text-sm font-medium" aria-label="Record type">
        {CUSTOM_FIELD_OBJECTS.map((o) => (
          <Link
            key={o.object}
            href={`?object=${o.object}`}
            aria-current={o.object === object ? "page" : undefined}
            className={cn("rounded-md px-3 py-1 transition", o.object === object ? "bg-surface text-ink shadow-xs" : "text-muted hover:text-ink")}
          >
            {o.label}
          </Link>
        ))}
      </nav>

      {fields.length === 0 ? (
        <EmptyState icon={SlidersHorizontal} title={`No ${recordName} fields yet`} action={addButton}>
          {object === "contact"
            ? "Track anything that matters to this business: budget, lead stage, next follow-up date, treatment interest…"
            : "Track deal details: budget, expected close date, products of interest, decision maker…"}
        </EmptyState>
      ) : (
        <div className="space-y-4">
          {[...groups.entries()].map(([folder, list]) => (
            <Card key={folder}>
              <p className="flex items-center gap-2 border-b border-line px-5 py-2.5 text-xs font-medium tracking-wide text-muted uppercase">
                <Folder className="size-3.5" /> {folder || "No folder"}
              </p>
              <ul className="divide-y divide-line">
                {list.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 font-medium text-ink">
                        {f.label} <Badge>{fieldTypeLabel(f.type)}</Badge>
                      </p>
                      <p className="mt-0.5 truncate text-xs text-muted">
                        Merge tag: <code className="font-mono">{`{{${object === "contact" ? "contact" : "opportunity"}.${f.key}}}`}</code>
                        {OPTION_FIELD_TYPES.includes(f.type) ? ` · ${f.options.join(", ")}` : ""}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <FormDialog
                        trigger="Edit"
                        triggerVariant="secondary"
                        title={`Edit "${f.label}"`}
                        description="The type can't be changed once the field has values."
                        action={updateCustomFieldAction.bind(null, subAccountId, f.id)}
                        submitLabel="Save"
                      >
                        <Field label="Field name" name="label" defaultValue={f.label} required maxLength={60} />
                        {OPTION_FIELD_TYPES.includes(f.type) ? (
                          <div>
                            <Label htmlFor={`opts-${f.id}`} hint="one per line">
                              Choices
                            </Label>
                            <Textarea id={`opts-${f.id}`} name="options" rows={5} defaultValue={f.options.join("\n")} required />
                          </div>
                        ) : null}
                        <div className="grid grid-cols-2 gap-3">
                          <Field label="Folder" name="folder" defaultValue={f.folder ?? ""} maxLength={40} />
                          <Field label="Placeholder" name="placeholder" defaultValue={f.placeholder ?? ""} maxLength={100} />
                        </div>
                      </FormDialog>
                      <FormDialog
                        trigger="Delete"
                        triggerVariant="danger"
                        title={`Delete "${f.label}"?`}
                        description={`Its values are removed from every ${recordName}. This can't be undone.`}
                        action={deleteCustomFieldAction.bind(null, subAccountId, f.id)}
                        submitLabel="Delete field"
                        submitVariant="danger"
                      >
                        <span />
                      </FormDialog>
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
