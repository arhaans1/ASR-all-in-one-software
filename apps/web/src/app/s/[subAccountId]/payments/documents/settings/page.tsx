import { getBillingSettings, nextNumber, REMINDER_DAYS, reminderDayLabel } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, CardBody, CardHeader, Checkbox, Field, FileDropzone, PageHeader, SelectField, Textarea, Label } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { removeDocumentImageAction, saveBillingSettingsAction, uploadDocumentImageAction } from "../actions";
import { LookFields } from "../look-fields";

export const metadata = { title: "Document settings" };

const SERIES = [
  { key: "proposal", label: "Proposals" },
  { key: "estimate", label: "Estimates" },
  { key: "contract", label: "Contracts" },
  { key: "invoice", label: "GST invoices" },
  { key: "nonGst", label: "Non-GST invoices" },
] as const;

/** The saved signature or stamp: how it looks, a new one, or none. */
function SavedImage({ subAccountId, which, title, url }: { subAccountId: string; which: "signature" | "stamp"; title: string; url: string | null }) {
  return (
    <div className="space-y-3" data-saved-image={which}>
      <p className="text-sm font-medium text-ink">{title}</p>
      <div className="grid h-28 place-items-center rounded-lg border border-line bg-white p-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- the account's own image, at its stored address */}
        {url ? <img src={url} alt={title} className="max-h-20 max-w-full object-contain" /> : <span className="text-sm text-neutral-500">None yet</span>}
      </div>
      <ActionForm action={uploadDocumentImageAction.bind(null, subAccountId, which)} className="space-y-2" resetOnSuccess>
        <FileDropzone name="image" accept="image/png,image/jpeg,image/webp" maxBytes={1024 * 1024} required label="Choose an image or drag it here" inputLabel={`${title} image`} hint="PNG, JPG or WebP, up to 1 MB" />
        <SubmitButton variant="secondary" size="sm">{url ? `Replace ${title.toLowerCase()}` : `Upload ${title.toLowerCase()}`}</SubmitButton>
      </ActionForm>
      {url ? (
        <ActionForm action={removeDocumentImageAction.bind(null, subAccountId, which)}>
          <SubmitButton variant="ghost" size="sm" className="text-danger hover:text-danger">Remove {title.toLowerCase()}</SubmitButton>
        </ActionForm>
      ) : null}
    </div>
  );
}

/** Bank details for payment by transfer, the saved signature and stamp for contracts, number series, and the default terms and agreement text (docs/DOCUMENTS.md). */
export default async function DocumentSettingsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "payments");
  if (ctx.level !== "platform_admin" && !ctx.permissions.includes("settings.edit")) notFound();
  const s = await asUser((tx) => getBillingSettings(tx, subAccountId));
  const base = `/s/${subAccountId}/payments/documents`;
  const example = (key: (typeof SERIES)[number]["key"]) =>
    key === "nonGst" ? nextNumber(s, "invoice", "non_gst") : nextNumber(s, key, "gst");

  return (
    <>
      <PageHeader
        eyebrow={
          <Link href={base} className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft className="size-3" /> Proposals &amp; invoices
          </Link>
        }
        title="Document settings"
        description="Your bank details, how documents are numbered, and the text new ones start with. Your GSTIN, legal name and address come from the business profile on Payments."
      />
      <ActionForm action={saveBillingSettingsAction.bind(null, subAccountId)} className="max-w-3xl space-y-6">
        <Card data-look-settings="">
          <CardHeader
            title="Look"
            description="How your proposals, estimates, contracts and invoices look, on the client's page and in the PDF. Editorial is a clean printed look with large headings; Classic uses your colour throughout. A template or a document can have its own."
          />
          <CardBody className="space-y-3">
            <LookFields scope="settings" values={s} />
            <p className="text-xs text-muted">New proposals and contracts start with the subtitle. Without an accent colour, your Brand Kit&apos;s first colour is used.</p>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Bank details" description="Shown on documents that have “Show bank details” on, so clients can pay by bank transfer or UPI. You then record the payment." />
          <CardBody className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Account name" name="bankAccountName" maxLength={200} defaultValue={s.bankAccountName ?? ""} />
              <Field label="Account number" name="bankAccountNumber" maxLength={40} inputMode="numeric" defaultValue={s.bankAccountNumber ?? ""} />
              <Field label="IFSC" name="bankIfsc" maxLength={11} placeholder="HDFC0001234" defaultValue={s.bankIfsc ?? ""} />
              <Field label="Bank" name="bankName" maxLength={200} defaultValue={s.bankName ?? ""} />
              <Field label="Branch" name="bankBranch" hint="optional" maxLength={200} defaultValue={s.bankBranch ?? ""} />
              <Field label="UPI ID" name="upiId" hint="optional" maxLength={100} placeholder="business@okhdfc" defaultValue={s.upiId ?? ""} />
            </div>
            <Field label="Note under the bank details" name="paymentNote" hint="optional" maxLength={1000} placeholder="Please share the UTR number after paying." defaultValue={s.paymentNote ?? ""} />
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Numbering"
            description="Each type has its own series. Set the prefix and the next number (to carry on from your old invoices, e.g. 33). Every new document takes the next number; you can still change one document's number by hand."
          />
          <CardBody className="space-y-4">
            <div className="space-y-3">
              {SERIES.map(({ key, label }) => (
                <div key={key} className="grid items-end gap-3 sm:grid-cols-[10rem_1fr_1fr_8rem]">
                  <p className="pb-2 text-sm font-medium text-ink">{label}</p>
                  <Field label="Prefix" aria-label={`${label} prefix`} name={`${key}Prefix`} maxLength={10} defaultValue={s[`${key}Prefix`]} />
                  <Field label="Next number" aria-label={`${label}: next number`} name={`${key}Next`} type="number" min={1} max={99999999} required defaultValue={s[`${key}Next`]} />
                  <p className="pb-2 font-mono text-sm text-muted" aria-label={`Next ${label.toLowerCase()} number`}>{example(key)}</p>
                </div>
              ))}
            </div>
            <SelectField label="Minimum digits" name="numberPadding" defaultValue={String(s.numberPadding)} className="max-w-xs">
              <option value="0">As is (INV-7)</option>
              <option value="2">2 (INV-07)</option>
              <option value="3">3 (INV-007)</option>
              <option value="4">4 (INV-0007)</option>
              <option value="5">5</option>
              <option value="6">6</option>
            </SelectField>
            <p className="text-xs text-muted">Prefixes can use letters, numbers, “-” and “/” (GST invoice numbers allow up to 16 characters in all).</p>
          </CardBody>
        </Card>

        <Card data-reminder-settings="">
          <CardHeader
            title="Payment reminders"
            description="Email clients about unpaid invoices around the due date (or the due date of the next part of a payment schedule), from your account's email, from 9 am. Each invoice can turn them off. Clients with Do not disturb on for email get none."
          />
          <CardBody className="space-y-4">
            <Checkbox name="remindersEnabled" label="Send payment reminders for unpaid invoices" defaultChecked={s.remindersEnabled} />
            <fieldset>
              <legend className="mb-2 text-sm font-medium text-ink">Send them</legend>
              <div className="grid gap-2 sm:grid-cols-3">
                {REMINDER_DAYS.map((d) => (
                  <Checkbox key={d} name="reminderDays" value={String(d)} label={reminderDayLabel(d)} defaultChecked={s.reminderDays.includes(d)} />
                ))}
              </div>
              <p className="mt-2 text-xs text-muted">Invoices without a due date get no reminders. Days before the invoice was sent are skipped.</p>
            </fieldset>
          </CardBody>
        </Card>

        <Card data-sign-reminder-settings="">
          <CardHeader
            title="Reminders to sign"
            description="Email whoever hasn't answered a proposal, estimate or contract yet (the client, and other signers on their own links), from your account's email, from 9 am. Each document can turn them off. Proposals and estimates past their date, and people with Do not disturb on for email, get none."
          />
          <CardBody className="space-y-4">
            <Checkbox name="signRemindersEnabled" label="Send reminders to sign or accept" defaultChecked={s.signRemindersEnabled} />
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField label="Every" name="signReminderEvery" defaultValue={String(s.signReminderEvery)}>
                {Array.from({ length: 14 }, (_, i) => i + 1).map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? "Every day" : `Every ${n} days`}
                  </option>
                ))}
              </SelectField>
              <SelectField label="Up to" name="signReminderMax" defaultValue={String(s.signReminderMax)}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? "1 reminder" : `${n} reminders`} per person
                  </option>
                ))}
              </SelectField>
            </div>
            <p className="text-xs text-muted">The first goes that many days after it was sent. Sending it again after a decline starts over.</p>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Default text" description="New documents start with these; change them on any document." />
          <CardBody className="space-y-4">
            <div>
              <Label htmlFor="defaultTerms">Terms</Label>
              <Textarea id="defaultTerms" name="defaultTerms" rows={5} maxLength={20000} defaultValue={s.defaultTerms ?? ""} placeholder="Payment due within 7 days. 50% advance before work starts." />
            </div>
            <div>
              <Label htmlFor="defaultContract">Agreement (contracts)</Label>
              <Textarea id="defaultContract" name="defaultContract" rows={10} maxLength={50000} defaultValue={s.defaultContract ?? ""} placeholder="This agreement is between…" />
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Authorised signatory" description="Who signs contracts and proposals for your business. Shown under the saved signature, and filled in when you countersign." />
          <CardBody>
            <Field label="Name" name="defaultSignerName" hint="optional" maxLength={120} placeholder="Priya Sharma, Director" defaultValue={s.defaultSignerName ?? ""} className="max-w-md" />
          </CardBody>
        </Card>
        <SubmitButton>Save settings</SubmitButton>
      </ActionForm>
      <Card className="mt-6 max-w-3xl" data-saved-signature="">
        <CardHeader
          title="Signature and stamp"
          description="Put on every contract and proposal you send, for your business. Ones someone here countersigns get them when that person signs. Ones already sent keep what they were sent with. A PNG with a clear background looks best."
        />
        <CardBody className="grid gap-6 sm:grid-cols-2">
          <SavedImage subAccountId={subAccountId} which="signature" title="Signature" url={s.signatureImageUrl} />
          <SavedImage subAccountId={subAccountId} which="stamp" title="Company stamp" url={s.stampImageUrl} />
        </CardBody>
      </Card>
    </>
  );
}
