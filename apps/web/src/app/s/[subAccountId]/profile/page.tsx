import { getAgencyAccess, getTaxProfile, myPermissions, stateName, oneByOne } from "@asr/core";
import { notFound } from "next/navigation";
import { SubAccountFields } from "@/components/account-menu";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Badge, Card, CardBody, CardHeader, Checkbox, Field, Label, PageHeader, Textarea } from "@/components/ui";
import { asUser, requireSubAccount, startLoading } from "@/lib/session";
import { archiveSubAccountAction, updateSubAccountAction } from "../../../account-actions";
import { removeBusinessLogoAction, saveTaxProfileAction, uploadBusinessLogoAction } from "./actions";

export const metadata = { title: "Settings" };

export default async function BusinessProfilePage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const own = startLoading(asUser((tx) => oneByOne(() => getTaxProfile(tx, subAccountId), () => myPermissions(tx, subAccountId))));
  const ctx = await requireSubAccount(subAccountId);
  const [[profile, perms], agency] = await Promise.all([own(), asUser((tx) => getAgencyAccess(tx, ctx.userId, ctx.agency.id))]);
  const canEdit = perms.includes("settings.edit") || ctx.level === "platform_admin";
  if (!canEdit && !perms.includes("settings.view") && !perms.includes("payments.view")) notFound();
  const canChangeKind = agency?.role === "platform_admin" || !!agency?.permissions.includes("sub_accounts.create");
  const canDelete = agency?.role === "platform_admin" || !!agency?.permissions.includes("sub_accounts.delete");

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="Settings" description={`${ctx.subAccount.name}'s account settings and registered business details. GST invoices are issued from these.`} />
      <Card>
        <CardHeader title="Account" description="The account's name and the time zone its calendars, reports and scheduled sends use." />
        <CardBody>
          <ActionForm action={updateSubAccountAction.bind(null, ctx.agency.id, subAccountId)} className="space-y-4">
            <fieldset disabled={!canEdit} className="grid gap-4 sm:grid-cols-2">
              <SubAccountFields account={ctx.subAccount} canChangeKind={canChangeKind} idPrefix="settings" />
            </fieldset>
            {canEdit ? (
              <div className="flex justify-end">
                <SubmitButton>Save</SubmitButton>
              </div>
            ) : null}
          </ActionForm>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Logo" description="Shown on emails this account sends. PNG, JPG or WebP, up to 1 MB. If you don't add one, emails use the business name." />
        <CardBody>
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
            <div className="flex h-24 w-full items-center justify-center rounded-xl border border-dashed border-line-strong bg-surface-muted/50 sm:w-48">
              {profile.logoUrl ? <img src={profile.logoUrl} alt={`${ctx.subAccount.name} logo`} className="max-h-16 max-w-[180px] object-contain" /> : <span className="text-sm font-semibold text-ink">{ctx.subAccount.name}</span>}
            </div>
            {canEdit ? (
              <div className="flex flex-1 flex-col gap-3">
                <ActionForm action={uploadBusinessLogoAction.bind(null, subAccountId)} className="flex flex-wrap items-center gap-2" resetOnSuccess>
                  <input type="file" name="logo" aria-label="Logo file" accept="image/png,image/jpeg,image/webp" required className="min-w-0 flex-1 text-sm text-muted file:mr-3 file:h-9 file:cursor-pointer file:rounded-lg file:border file:border-line file:bg-surface file:px-3 file:text-sm file:font-medium file:text-ink" />
                  <SubmitButton>Upload</SubmitButton>
                </ActionForm>
                {profile.logoUrl ? (
                  <ActionForm action={removeBusinessLogoAction.bind(null, subAccountId)}>
                    <SubmitButton variant="ghost" size="sm" className="text-danger hover:text-danger">Remove logo</SubmitButton>
                  </ActionForm>
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-muted">Only people who can change settings can edit this.</p>
            )}
          </div>
        </CardBody>
      </Card>
      <Card>
        <CardHeader
          title="GST and invoices"
          description="When a product with GST turned on is paid, a tax invoice is issued automatically and the buyer gets a link to it on the thank-you page and by email."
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
                  maxLength={20}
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
              <div>
                <Checkbox name="emailBuyers" defaultChecked={profile.emailBuyers !== false} label="Email buyers their invoice, and their credit note when you refund" />
                <p className="mt-1 text-xs text-muted">Sent from this account&apos;s email and saved in the contact&apos;s conversation.</p>
              </div>
            </fieldset>
            {canEdit ? <SubmitButton>Save</SubmitButton> : <p className="text-sm text-muted">Only people who can change settings can edit this.</p>}
          </ActionForm>
        </CardBody>
      </Card>
      {canDelete ? (
        <Card className="border-danger/30">
          <CardHeader
            title="Delete this account"
            description="Nobody can open it, its pages, forms and booking links stop working and nothing more is sent from it. You can restore it from the agency's client accounts for 30 days; after that it's deleted for good with all its data."
            actions={
              <ConfirmDialog
                trigger="Delete account"
                triggerVariant="danger"
                title={`Delete ${ctx.subAccount.name}?`}
                description="You can restore it for 30 days from the agency's client accounts."
                action={archiveSubAccountAction.bind(null, ctx.agency.id, subAccountId, "agency")}
                confirmLabel="Delete account"
                typeToConfirm={ctx.subAccount.name}
              />
            }
          />
        </Card>
      ) : null}
    </div>
  );
}
