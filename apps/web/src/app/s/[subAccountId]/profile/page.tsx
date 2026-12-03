import { getTaxProfile, myPermissions, stateName } from "@asr/core";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, Field, Label, PageHeader, Textarea } from "@/components/ui";
import { asUser, requireSubAccount } from "@/lib/session";
import { saveTaxProfileAction } from "./actions";

export const metadata = { title: "Business profile" };

export default async function BusinessProfilePage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  const { profile, perms } = await asUser(async (tx) => ({ profile: await getTaxProfile(tx, subAccountId), perms: await myPermissions(tx, subAccountId) }));
  const canEdit = perms.includes("settings.edit");
  if (!canEdit && !perms.includes("settings.view") && !perms.includes("payments.view")) notFound();

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="Business profile" description={`${ctx.subAccount.name}'s registered business details. GST invoices are issued from these.`} />
      <Card>
        <CardHeader
          title="GST and invoices"
          description="When a product with GST turned on is paid, a tax invoice is issued automatically and the buyer gets a link to it on the thank-you page."
          actions={profile.complete ? <Badge tone="success">Invoices on</Badge> : <Badge tone="warning">Invoices off</Badge>}
        />
        <CardBody>
          <ActionForm action={saveTaxProfileAction.bind(null, subAccountId)} className="space-y-4">
            <fieldset disabled={!canEdit} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label="GSTIN"
                  name="gstin"
                  defaultValue={profile.gstin ?? ""}
                  maxLength={15}
                  placeholder="27ABCDE1234F1Z5"
                  hint={profile.gstin ? stateName(profile.gstin.slice(0, 2)) : "15 characters"}
                  autoComplete="off"
                />
                <Field label="Legal name" name="legalName" defaultValue={profile.legalName ?? ""} maxLength={200} placeholder="As on your GST registration" />
              </div>
              <div>
                <Label htmlFor="gst-address">Registered address</Label>
                <Textarea id="gst-address" name="address" defaultValue={profile.address ?? ""} rows={3} maxLength={500} placeholder="Street, city, state, PIN" />
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="HSN/SAC" name="hsnSac" defaultValue={profile.hsnSac ?? ""} pattern="[0-9]{4,8}" placeholder="999293" hint="products can override it" />
                <Field label="GST rate (%)" name="gstRate" type="number" min={1} max={40} step={1} defaultValue={profile.gstRate} required />
                <Field
                  label="Invoice prefix"
                  name="invoicePrefix"
                  defaultValue={profile.invoicePrefix}
                  required
                  maxLength={3}
                  pattern="[A-Za-z0-9]{1,3}"
                  hint={`next: ${profile.nextNumber}`}
                />
              </div>
              <p className="text-xs text-muted">
                Invoice numbers run per financial year (April to March): PREFIX/2026-27/0001, 0002… GST allows at most 16 characters, so the prefix is up to 3.
                Sales to buyers are charged CGST + SGST in your state; buyers aren&apos;t asked for their GSTIN or address.
              </p>
            </fieldset>
            {canEdit ? <SubmitButton>Save</SubmitButton> : <p className="text-sm text-muted">Only people who can change settings can edit this.</p>}
          </ActionForm>
        </CardBody>
      </Card>
    </div>
  );
}
