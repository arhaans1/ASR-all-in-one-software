import { getAccountBrandKit, getAccountBusiness, getAgencyAccess, getTaxProfile, stateName, oneByOne } from "@asr/core";
import { notFound } from "next/navigation";
import { SubAccountFields } from "@/components/account-menu";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmailLogoPreview } from "@/components/email-logo-preview";
import { Badge, Card, CardBody, CardHeader, Checkbox, Field, FileDropzone, Label, PageHeader, Select, Textarea } from "@/components/ui";
import { asUser, requireSubAccount, startLoading } from "@/lib/session";
import { AccountSettingsTabs } from "../account-settings-tabs";
import { archiveSubAccountAction, updateSubAccountAction } from "../../../account-actions";
import { removeBusinessLogoAction, removeDarkBusinessLogoAction, saveBrandKitAction, saveTaxProfileAction, uploadBusinessLogoAction, uploadDarkBusinessLogoAction } from "./actions";

export const metadata = { title: "Settings" };

/** Settings → Account, Brand or GST (`?tab=`), the business profile's three views (account-settings-tabs.tsx). */
export default async function BusinessProfilePage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { subAccountId } = await params;
  const asked = (await searchParams).tab;
  const tab = asked === "brand" || asked === "gst" ? asked : "account";
  const own = startLoading(asUser((tx) => oneByOne(() => getTaxProfile(tx, subAccountId), () => getAccountBrandKit(tx, subAccountId), () => getAccountBusiness(tx, subAccountId))));
  const ctx = await requireSubAccount(subAccountId);
  // The person's permissions come with the account (requireSubAccount): no second app.my_permissions call.
  const perms = ctx.permissions;
  const [[profile, kit, business], agency] = await Promise.all([own(), asUser((tx) => getAgencyAccess(tx, ctx.userId, ctx.agency.id))]);
  // Agency staff with "Edit client accounts" (or the agency's owners) change everything about the account; its own people
  // with settings.edit its name and time zone (app.update_sub_account).
  const canChangeKind = agency?.role === "platform_admin" || agency?.role === "owner" || !!agency?.permissions.includes("sub_accounts.edit");
  const canEdit = perms.includes("settings.edit") || ctx.level === "platform_admin" || canChangeKind;
  if (!canEdit && !perms.includes("settings.view") && !perms.includes("payments.view")) notFound();
  const canDelete = agency?.role === "platform_admin" || !!agency?.permissions.includes("sub_accounts.delete");


  return (
    <div className="max-w-5xl">
      <PageHeader title="Settings" description={`${ctx.subAccount.name}'s account settings and registered business details. GST invoices are issued from these.`} />
      <AccountSettingsTabs subAccountId={subAccountId} active={tab} ctx={ctx} />
      <div className="space-y-6">
      {tab === "account" ? (
      <Card id="account">
        <CardHeader title="Account" description="The account's name, the time zone its calendars, reports and scheduled sends use, and the business phone and address you can add to messages, documents and pages." />
        <CardBody>
          <ActionForm action={updateSubAccountAction.bind(null, ctx.agency.id, subAccountId)} className="space-y-4">
            <fieldset disabled={!canEdit} className="grid gap-4 sm:grid-cols-2">
              <SubAccountFields account={{ ...ctx.subAccount, onboardingLock: ctx.onboardingLock }} canChangeKind={canChangeKind} idPrefix="settings" />
              <Field label="Business phone" name="business_phone" id="settings-business-phone" type="tel" defaultValue={business.phone ?? ""} maxLength={40} autoComplete="tel" hint="Merge field: {{location.phone}}" />
              <div className="sm:col-span-2">
                <Label htmlFor="settings-business-address">Business address</Label>
                <Textarea id="settings-business-address" name="business_address" defaultValue={business.address ?? ""} rows={3} maxLength={500} placeholder="Street, city, state, PIN" />
                <p className="mt-1 text-xs text-muted">Merge field: {"{{location.address}}"}</p>
              </div>
            </fieldset>
            {canEdit ? (
              <div className="flex justify-end">
                <SubmitButton>Save</SubmitButton>
              </div>
            ) : null}
          </ActionForm>
        </CardBody>
      </Card>
      ) : null}
      {tab === "brand" ? (
      <>
      <Card id="logo">
        <CardHeader title="Logo" description="Shown on emails this account sends and at the top of its proposals, contracts and invoices. PNG, JPG or WebP, up to 1 MB. If you don't add one, emails use the business name." />
        <CardBody>
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
            <div className="flex h-24 w-full items-center justify-center rounded-xl border border-dashed border-line-strong bg-surface-muted/50 sm:w-48">
              {profile.logoUrl ? <img src={profile.logoUrl} alt={`${ctx.subAccount.name} logo`} className="max-h-16 max-w-[180px] object-contain" /> : <span className="text-sm font-semibold text-ink">{ctx.subAccount.name}</span>}
            </div>
            {canEdit ? (
              <div className="flex flex-1 flex-col gap-3">
                <ActionForm action={uploadBusinessLogoAction.bind(null, subAccountId)} className="flex flex-wrap items-center gap-2" resetOnSuccess>
                  <FileDropzone name="logo" accept="image/png,image/jpeg,image/webp" maxBytes={1024 * 1024} required label="Choose a logo or drag it here" inputLabel="Logo file" hint="PNG, JPG or WebP, up to 1 MB" className="min-w-0 flex-1 basis-64" />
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
            <div className="mt-6 flex flex-col gap-5 border-t border-line pt-5 sm:flex-row sm:items-center">
              <div className="flex h-24 w-full items-center justify-center rounded-xl border border-dashed border-line-strong bg-neutral-900 sm:w-48">
                {profile.logoUrlDark ? <img src={profile.logoUrlDark} alt={`${ctx.subAccount.name} dark-mode logo`} className="max-h-16 max-w-[160px] object-contain" /> : <span className="px-3 text-center text-xs text-neutral-400">Dark-mode logo (optional)</span>}
              </div>
              <div className="flex flex-1 flex-col gap-3">
                <p className="text-sm text-muted">
                  Optional: a version of your logo for dark backgrounds (light text). Mail apps in dark mode (like Apple Mail) show it instead of the automatic copy.
                </p>
                {canEdit ? (
                <><ActionForm action={uploadDarkBusinessLogoAction.bind(null, subAccountId)} className="flex flex-wrap items-center gap-2" resetOnSuccess>
                  <FileDropzone name="logo" accept="image/png,image/jpeg,image/webp" maxBytes={1024 * 1024} required label="Choose the dark-mode logo or drag it here" inputLabel="Dark-mode logo image" hint="PNG, JPG or WebP, up to 1 MB" className="min-w-0 flex-1 basis-64" />
                  <SubmitButton variant="secondary">Upload dark-mode logo</SubmitButton>
                </ActionForm>
                {profile.logoUrlDark ? (
                  <ActionForm action={removeDarkBusinessLogoAction.bind(null, subAccountId)}>
                    <SubmitButton variant="ghost" size="sm" className="text-danger hover:text-danger">Remove dark-mode logo</SubmitButton>
                  </ActionForm>
                ) : null}
                </>
                ) : null}
              </div>
            </div>
            <EmailLogoPreview logoUrl={profile.logoUrl} logoUrlDark={profile.logoUrlDark} name={ctx.subAccount.name} />
        </CardBody>
      </Card>
      <Card id="brand-kit">
        <CardHeader
          title="Brand kit"
          description="New pages, forms and emails start in these colours and font, the page editor offers them, and the AI writers use the tagline and tone of voice."
        />
        <CardBody>
          <ActionForm action={saveBrandKitAction.bind(null, subAccountId)} className="space-y-4">
            <fieldset disabled={!canEdit} className="space-y-4">
              <Field
                label="Business name"
                name="businessName"
                defaultValue={kit.businessName ?? ""}
                maxLength={120}
                placeholder={ctx.subAccount.name}
                hint="The name your students see on the portal's sign-in page and browser tab. Left empty, the account's name is used."
                autoComplete="organization"
              />
              <div>
                <Field
                  label="Colours"
                  name="colors"
                  defaultValue={kit.colors.join(", ")}
                  maxLength={200}
                  placeholder="#1f6feb, #f97316, #111827"
                  hint="Up to 8, the main colour first. Hex codes, separated by commas."
                  autoComplete="off"
                />
                {kit.colors.length ? (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {kit.colors.map((c, i) => (
                      <span key={c} className="flex items-center gap-1.5 rounded-full border border-line px-2 py-0.5 text-xs text-muted">
                        <span className="size-3.5 rounded-full border border-line" style={{ background: c }} />
                        {c}
                        {i === 0 ? " (main)" : ""}
                      </span>
                    ))}
                  </div>
                ) : kit.primaryColor ? (
                  <p className="mt-1 text-xs text-muted">Until you add colours, {kit.primaryColor} (the agency&apos;s colour) is used.</p>
                ) : null}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="brand-font">Page font</Label>
                  <Select id="brand-font" name="font" defaultValue={kit.font}>
                    <option value="sans">Modern</option>
                    <option value="serif">Classic</option>
                  </Select>
                </div>
                <Field label="Tagline" name="tagline" defaultValue={kit.tagline ?? ""} maxLength={200} placeholder="Healthy smiles for the whole family" />
              </div>
              <div>
                <Label htmlFor="brand-voice">Tone of voice</Label>
                <Textarea
                  id="brand-voice"
                  name="voice"
                  defaultValue={kit.voice ?? ""}
                  rows={3}
                  maxLength={1000}
                  placeholder="Warm and simple. Short sentences, no jargon. We say 'you' and 'we'."
                />
                <p className="mt-1 text-xs text-muted">The AI page and email writers and connected AI apps (MCP) write like this.</p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Privacy policy link" name="privacyUrl" type="url" defaultValue={kit.privacyUrl ?? ""} maxLength={500} placeholder="https://yourbusiness.com/privacy" autoComplete="off" />
                <Field label="Terms link" name="termsUrl" type="url" defaultValue={kit.termsUrl ?? ""} maxLength={500} placeholder="https://yourbusiness.com/terms" autoComplete="off" />
              </div>
              <p className="-mt-2 text-xs text-muted">Shown at the bottom of your student portal (courses and community) and its sign-in page. Left empty, no links are shown.</p>
            </fieldset>
            {canEdit ? <SubmitButton>Save brand kit</SubmitButton> : <p className="text-sm text-muted">Only people who can change settings can edit this.</p>}
          </ActionForm>
        </CardBody>
      </Card>
      </>
      ) : null}
      {tab === "gst" ? (
      <Card id="gst">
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
      ) : null}
      {canDelete && tab === "account" ? (
        <Card id="delete" className="border-danger/30">
          <CardHeader
            title="Delete this account"
            description="Nobody can open it, its pages, forms and booking links stop working and nothing more is sent from it. You can restore it from the agency's client accounts for 7 days; after that it's deleted for good with all its data."
            actions={
              <ConfirmDialog
                trigger="Delete account"
                triggerVariant="danger"
                title={`Delete ${ctx.subAccount.name}?`}
                description="You can restore it for 7 days from the agency's client accounts."
                action={archiveSubAccountAction.bind(null, ctx.agency.id, subAccountId, "agency")}
                confirmLabel="Delete account"
                typeToConfirm={ctx.subAccount.name}
              />
            }
          />
        </Card>
      ) : null}
      </div>
    </div>
  );
}
