import { canManage, CUSTOM_FIELD_TYPES, listCustomFields } from "@asr/core";
import { ArrowLeft, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FormDialog } from "@/components/form-dialog";
import { Badge, Card, EmptyState, Field, Label, PageHeader, Textarea } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { createCustomFieldAction, deleteCustomFieldAction, updateCustomFieldAction } from "../actions";
import { FieldTypeInputs } from "./field-type-inputs";

export const metadata = { title: "Custom fields" };

const TYPE_LABEL = Object.fromEntries(CUSTOM_FIELD_TYPES.map((t) => [t.type, t.label]));

export default async function CustomFieldsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "contacts");
  if (!canManage(ctx.level)) notFound();
  const fields = await asUser((tx) => listCustomFields(tx, subAccountId));

  const addButton = (
    <FormDialog
      trigger="Add field"
      title="Add a custom field"
      description="It appears on every contact in this account, and can be filled in by import."
      action={createCustomFieldAction.bind(null, subAccountId)}
      submitLabel="Add field"
    >
      <Field label="Field name" name="label" required maxLength={60} placeholder="Budget, Lead stage, Next call…" autoFocus />
      <FieldTypeInputs />
    </FormDialog>
  );

  return (
    <div className="max-w-3xl">
      <Link href={`/s/${subAccountId}/contacts`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Contacts
      </Link>
      <PageHeader title="Custom fields" description={`Extra details you track for contacts at ${ctx.subAccount.name}.`} actions={fields.length ? addButton : null} />
      {fields.length === 0 ? (
        <EmptyState icon={SlidersHorizontal} title="No custom fields yet" action={addButton}>
          Track anything that matters to this business: budget, lead stage, next follow-up date, treatment interest…
        </EmptyState>
      ) : (
        <Card>
          <ul className="divide-y divide-line">
            {fields.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 font-medium text-ink">
                    {f.label} <Badge>{TYPE_LABEL[f.type]}</Badge>
                  </p>
                  <p className="mt-0.5 truncate text-xs text-muted">
                    Import column: <code className="font-mono">{f.key}</code>
                    {f.type === "select" ? ` · ${f.options.join(", ")}` : ""}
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
                    {f.type === "select" ? (
                      <div>
                        <Label htmlFor={`opts-${f.id}`} hint="one per line">
                          Choices
                        </Label>
                        <Textarea id={`opts-${f.id}`} name="options" rows={5} defaultValue={f.options.join("\n")} required />
                      </div>
                    ) : null}
                  </FormDialog>
                  <FormDialog
                    trigger="Delete"
                    triggerVariant="danger"
                    title={`Delete "${f.label}"?`}
                    description="Its values are removed from every contact. This can't be undone."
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
      )}
    </div>
  );
}
