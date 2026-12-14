import { stateName, type ContactBilling } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CopyLink } from "@/components/copy-link";
import { Card, CardBody, CardHeader, Select } from "@/components/ui";
import { requestBillingDetailsAction } from "./billing-actions";

/**
 * A contact's billing details (from their company), and "Request billing details": a signed form link sent by email or
 * WhatsApp, or copied (docs/PAYMENTS.md "Client billing details").
 */
export function BillingCard({ subAccountId, billing, link, canSend, bare = false }: { subAccountId: string; billing: ContactBilling; link: string; canSend: boolean; /** Just the content (the contact page's About column has its own section). */ bare?: boolean }) {
  const has = billing.gstin || billing.address;
  const body = (
    <>
        {has ? (
          <dl className="space-y-1">
            <div>
              <dt className="sr-only">Billing name</dt>
              <dd className="font-medium text-ink">
                {billing.companyId ? (
                  <Link href={`/s/${subAccountId}/contacts/companies/${billing.companyId}`} className="hover:underline">
                    {billing.companyName}
                  </Link>
                ) : (
                  (billing.companyName ?? billing.name)
                )}
              </dd>
            </div>
            {billing.gstin ? <dd>GSTIN {billing.gstin}</dd> : billing.pan ? <dd>PAN {billing.pan}</dd> : null}
            {billing.address ? <dd className="whitespace-pre-line text-muted">{billing.address}</dd> : null}
            {billing.stateCode ? <dd className="text-muted">{stateName(billing.stateCode)}</dd> : null}
          </dl>
        ) : (
          <p className="text-muted">No billing details yet. Send them the form, or add them on their company.</p>
        )}
        {canSend ? (
          <>
            <ActionForm action={requestBillingDetailsAction.bind(null, subAccountId, billing.contactId)} className="flex flex-wrap items-center gap-2">
              <Select name="channel" aria-label="Send by" className="w-auto" defaultValue={billing.email ? "email" : "whatsapp_qr"}>
                <option value="email">Email</option>
                <option value="whatsapp_qr">WhatsApp (QR)</option>
                <option value="whatsapp">WhatsApp API (within 24 hours of their last message)</option>
              </Select>
              <SubmitButton size="sm" variant="secondary">
                {has ? "Ask them to update" : "Request billing details"}
              </SubmitButton>
            </ActionForm>
            <CopyLink url={link} note="Or copy the form link (it works for 30 days)." />
          </>
        ) : null}
    </>
  );
  if (bare) return <div className="space-y-3 py-1.5 text-sm">{body}</div>;
  return (
    <Card>
      <CardHeader title="Billing details" description="Used on proposals, estimates, contracts and invoices." />
      <CardBody className="space-y-3 text-sm">{body}</CardBody>
    </Card>
  );
}
