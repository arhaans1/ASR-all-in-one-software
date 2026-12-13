import { availableMergeTags, buildMergeContext, getAccountBusiness, canManage, contactDisplayName, listCustomFields, listCustomValues, newestContact } from "@asr/core";
import { Braces } from "lucide-react";
import { notFound } from "next/navigation";
import { CopyText } from "@/components/copy-text";
import { FormDialog } from "@/components/form-dialog";
import { Card, EmptyState, Field, Label, PageHeader, Textarea } from "@/components/ui";
import { AccountSettingsTabs } from "../account-settings-tabs";
import { asUser, requireSubAccount, startLoading } from "@/lib/session";
import { createCustomValueAction, deleteCustomValueAction, updateCustomValueAction } from "./actions";
import { TemplatePreview } from "./template-preview";

export const metadata = { title: "Custom values" };

function ValueFields({ name = "", value = "", folder = "" }: { name?: string; value?: string; folder?: string | null }) {
  return (
    <>
      <Field label="Name" name="name" defaultValue={name} required maxLength={60} placeholder="Booking link" autoFocus={!name} />
      <div>
        <Label htmlFor="cv-value">Value</Label>
        <Textarea id="cv-value" name="value" defaultValue={value} rows={3} maxLength={5000} placeholder="https://calendly.com/dr-mehta" />
      </div>
      <Field label="Folder" hint="optional" name="folder" defaultValue={folder ?? ""} maxLength={40} placeholder="Links" />
    </>
  );
}

export default async function CustomValuesPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  // Started while the access check runs (RLS applies).
  const load = startLoading(
    asUser(async (tx) => ({
      values: await listCustomValues(tx, subAccountId),
      fields: await listCustomFields(tx, subAccountId),
      sample: await newestContact(tx, subAccountId),
      business: await getAccountBusiness(tx, subAccountId),
    })),
  );
  const ctx = await requireSubAccount(subAccountId);
  if (!canManage(ctx.level)) notFound();
  const { values, fields, sample, business } = await load();
  const groups = new Map<string, typeof values>();
  for (const v of values) groups.set(v.folder ?? "", [...(groups.get(v.folder ?? "") ?? []), v]);

  const addButton = (
    <FormDialog
      trigger="Add value"
      title="Add a custom value"
      description="Reusable text like a booking link, support number or office hours. Change it once and every message using it updates."
      action={createCustomValueAction.bind(null, subAccountId)}
      submitLabel="Add value"
    >
      <ValueFields />
    </FormDialog>
  );

  return (
    <div className="max-w-4xl space-y-6">
      <PageHeader
        title="Custom values"
        description={`Reusable details for ${ctx.subAccount.name}, inserted into messages as {{custom_values.…}}.`}
        actions={addButton}
      />
      <AccountSettingsTabs subAccountId={subAccountId} active="values" ctx={ctx} />
      {values.length === 0 ? (
        <EmptyState icon={Braces} title="No custom values yet" action={addButton}>
          Good first ones: booking link, support phone, address, office hours, current offer.
        </EmptyState>
      ) : (
        [...groups.entries()].map(([folder, list]) => (
          <Card key={folder}>
            {folder ? <p className="border-b border-line px-5 py-2.5 text-xs font-medium tracking-wide text-muted uppercase">{folder}</p> : null}
            <ul className="divide-y divide-line">
              {list.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-ink">{v.name}</p>
                    <p className="truncate text-sm text-muted">{v.value || <em>empty</em>}</p>
                    <CopyText text={`{{custom_values.${v.key}}}`} />
                  </div>
                  <div className="flex gap-2">
                    <FormDialog
                      trigger="Edit"
                      triggerVariant="secondary"
                      title={`Edit "${v.name}"`}
                      description="The merge tag stays the same, so existing messages keep working."
                      action={updateCustomValueAction.bind(null, subAccountId, v.id)}
                      submitLabel="Save"
                    >
                      <ValueFields name={v.name} value={v.value} folder={v.folder} />
                    </FormDialog>
                    <FormDialog
                      trigger="Delete"
                      triggerVariant="danger"
                      title={`Delete "${v.name}"?`}
                      description="Messages that use this tag will show it blank."
                      action={deleteCustomValueAction.bind(null, subAccountId, v.id)}
                      submitLabel="Delete"
                      submitVariant="danger"
                    >
                      <span />
                    </FormDialog>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        ))
      )}
      <TemplatePreview
        tags={availableMergeTags(fields, values)}
        sampleName={sample ? contactDisplayName(sample) : null}
        context={buildMergeContext({
          contact: sample,
          contactFields: fields,
          values,
          locationName: ctx.subAccount.name,
          locationPhone: business.phone,
          locationAddress: business.address,
          agencyName: ctx.agency.name,
          timeZone: ctx.subAccount.timezone,
        })}
      />
    </div>
  );
}
