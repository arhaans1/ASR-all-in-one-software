import { documentLink, documentProductChoices, documentRecurring, listDocumentTemplates, formatMoney, reminderDayLabel, SUBSCRIPTION_STATUSES, getBillingSettings, getDocument, type DocumentKind, type PublicDocument, oneByOne } from "@asr/core";
import { CONVERTS_TO, dueNow, everyLabel, isOverdue, KIND_LABEL, nextDueDate, PAYMENT_METHOD_LABEL, PAYMENT_METHODS, type DocumentStatus, type PaymentMethod } from "@asr/core/document-math";
import type { DocumentSeller } from "@asr/db";
import { ArrowLeft, ExternalLink } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { DocumentView } from "@/components/billing-doc/document-view";
import { CopyLink } from "@/components/copy-link";
import { FormDialog } from "@/components/form-dialog";
import { Card, CardBody, CardHeader, Field, Label, PageHeader, SelectField, Textarea } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { publishDocumentAction, recordPaymentAction, saveAsTemplateAction, sendDocumentAction, updateDocumentAction } from "../actions";
import { StatusBadge } from "../status-badge";
import { ClearPaymentButton, ConvertButton, DeleteButton, RefreshClientButton, RemovePaymentButton, VoidButton } from "./document-buttons";
import { DocumentEditor } from "./document-editor";

export const metadata = { title: "Document" };

const EDITABLE: DocumentStatus[] = ["draft", "sent", "viewed", "declined"];
const DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const SHORT_DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });
const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

export default async function DocumentPage({ params }: { params: Promise<{ subAccountId: string; documentId: string }> }) {
  const { subAccountId, documentId } = await params;
  // A malformed id would fail the uuid cast in the query (the error page): it's simply not found.
  if (!/^[0-9a-f-]{36}$/i.test(documentId)) notFound();
  const loaded = startLoading(
    asUser((tx) => oneByOne(() => getDocument(tx, subAccountId, documentId), () => getBillingSettings(tx, subAccountId), () => documentRecurring(tx, subAccountId, documentId))),
  );
  const ctx = await requireModule(subAccountId, "payments");
  const canManage = ctx.level === "platform_admin" || ctx.permissions.includes("payments.manage");
  const [[doc, settings, rec], products, templates] = await Promise.all([
    loaded(),
    canManage ? asUser((tx) => documentProductChoices(tx, subAccountId)) : [],
    canManage ? asUser((tx) => listDocumentTemplates(tx, subAccountId)) : [],
  ]);
  if (!doc) notFound();
  const base = `/s/${subAccountId}/payments/documents`;
  const kind = doc.kind as DocumentKind;
  const status = doc.status as DocumentStatus;
  const editable = canManage && EDITABLE.includes(status);
  const seller = doc.seller as DocumentSeller;
  const link = status !== "draft" ? documentLink(await requestOrigin(), doc.id) : null;
  const p = { subAccountId, documentId: doc.id };
  const payable = kind !== "proposal" && status !== "void";
  const due = doc.paidAt ? 0 : dueNow(doc.total, doc.paymentSchedule, doc.amountPaid);
  const left = doc.paidAt ? 0 : Math.max(0, doc.total - doc.amountPaid);
  const nextDue = nextDueDate(doc);
  const overdue = isOverdue(doc);
  const methodLabel = (m: string | null) => (m ? (PAYMENT_METHOD_LABEL[m as PaymentMethod]?.toLowerCase() ?? m) : "");

  const view: PublicDocument = {
    ...doc,
    kind,
    status,
    gstMode: doc.gstMode as "gst" | "non_gst",
    seller,
    respondedAt: doc.respondedAt?.toISOString() ?? null,
    paidAt: doc.paidAt?.toISOString() ?? null,
    business: seller.businessName ?? "",
    payOnline: false,
    dueNow: due,
    recurring: rec.recurring,
    bank:
      doc.showBankDetails && (settings.bankAccountNumber || settings.upiId)
        ? { accountName: settings.bankAccountName, accountNumber: settings.bankAccountNumber, ifsc: settings.bankIfsc, bankName: settings.bankName, branch: settings.bankBranch, upiId: settings.upiId, note: settings.paymentNote }
        : null,
  };

  return (
    <>
      <PageHeader
        eyebrow={
          <Link href={`${base}?kind=${kind}`} className="inline-flex items-center gap-1 hover:text-ink">
            <ArrowLeft className="size-3" /> Proposals &amp; invoices
          </Link>
        }
        title={
          <span className="inline-flex flex-wrap items-center gap-2">
            {KIND_LABEL[kind]} {doc.number} <StatusBadge status={status} paid={Boolean(doc.paidAt)} partlyPaid={doc.amountPaid > 0} overdue={overdue} />
          </span>
        }
        description={[doc.client.companyName || doc.client.name, formatMoney(doc.total, doc.currency), doc.gstMode === "non_gst" ? "Non-GST" : null].filter(Boolean).join(" · ")}
        actions={
          canManage ? (
            <>
              {status === "draft" ? <DeleteButton {...p} number={doc.number} /> : status !== "void" ? <VoidButton {...p} number={doc.number} /> : null}
              <FormDialog
                trigger="Save as template"
                triggerVariant="secondary"
                plusIcon={false}
                title="Save as template"
                description="Its lines, text and settings are kept, with the due date as days after the date. The client, number and dates aren't. Merge fields like {{contact.first_name}} fill in when you use it."
                action={saveAsTemplateAction.bind(null, subAccountId, doc.id)}
                submitLabel="Save template"
              >
                <Field label="Template name" name="name" defaultValue={doc.title ?? ""} maxLength={80} required />
                {templates.some((t) => t.kind === kind) ? (
                  <SelectField label="Save as" name="replaceId" defaultValue="">
                    <option value="">A new template</option>
                    {templates
                      .filter((t) => t.kind === kind)
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          Replace {t.name}
                        </option>
                      ))}
                  </SelectField>
                ) : null}
              </FormDialog>
              {status !== "void" && doc.contactId ? (
                <FormDialog trigger="Send" title={`Send ${KIND_LABEL[kind].toLowerCase()} ${doc.number}`} description="They get a message with the link to view it, accept or sign it, and pay." action={sendDocumentAction.bind(null, subAccountId, doc.id)} submitLabel="Send" plusIcon={false}>
                  <SelectField label="Send by" name="channel" defaultValue={doc.client.email ? "email" : "whatsapp_qr"}>
                    <option value="email">Email</option>
                    <option value="whatsapp_qr">WhatsApp (QR)</option>
                    <option value="whatsapp">WhatsApp API (within 24 hours of their last message)</option>
                  </SelectField>
                  <div>
                    <Label htmlFor="send-message" hint="optional">Message</Label>
                    <Textarea id="send-message" name="message" rows={4} maxLength={2000} placeholder="Leave empty for the standard message. Use {{link}} to place the link." />
                  </div>
                </FormDialog>
              ) : null}
            </>
          ) : null
        }
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {editable ? (
            <DocumentEditor
              doc={{ ...doc, kind, client: doc.client, sellerState: seller.stateCode ?? null }}
              products={products}
              action={updateDocumentAction.bind(null, subAccountId, doc.id)}
            />
          ) : (
            <Card className="overflow-hidden">
              <DocumentView doc={view} />
            </Card>
          )}
        </div>
        <div className="space-y-6">
          <Card>
            <CardHeader title="Client's link" />
            <CardBody className="space-y-3 text-sm">
              {link ? (
                <>
                  <CopyLink url={link} />
                  <a href={link} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand hover:underline">
                    Open the client&apos;s view <ExternalLink className="size-3" />
                  </a>
                </>
              ) : canManage ? (
                <ActionForm action={publishDocumentAction.bind(null, subAccountId, doc.id)} className="space-y-2">
                  <p className="text-muted">It&apos;s a draft, so the client can&apos;t open it yet. Send it, or mark it sent to share the link yourself.</p>
                  <SubmitButton size="sm" variant="secondary">Mark sent and get the link</SubmitButton>
                </ActionForm>
              ) : (
                <p className="text-muted">Draft.</p>
              )}
              {doc.sentAt ? <p className="text-muted">Sent {DATE.format(doc.sentAt)}</p> : null}
              {doc.viewedAt ? <p className="text-muted">Opened {DATE.format(doc.viewedAt)}</p> : null}
              {doc.respondedAt ? (
                <p className="text-muted">
                  {status === "declined" ? "Declined" : status === "signed" ? `Signed by ${doc.signerName}` : "Accepted"} {DATE.format(doc.respondedAt)}
                  {doc.signerIp ? ` (IP ${doc.signerIp})` : ""}
                </p>
              ) : null}
              {editable && doc.contactId ? <RefreshClientButton {...p} /> : null}
            </CardBody>
          </Card>

          {payable ? (
            <Card>
              <CardHeader title="Payment" />
              <CardBody className="space-y-3 text-sm">
                {doc.payments.length ? (
                  <ul className="divide-y divide-line" data-document-payments="">
                    {doc.payments.map((pay) => (
                      <li key={pay.id} className="flex items-center justify-between gap-2 py-1.5">
                        <span>
                          <span className="font-medium text-ink">{formatMoney(pay.amount, doc.currency)}</span> {DATE.format(pay.paidAt)} by {methodLabel(pay.method)}
                          {pay.reference ? <span className="block text-xs text-muted">Reference: {pay.reference}</span> : null}
                        </span>
                        {canManage && !pay.online ? <RemovePaymentButton {...p} paymentId={pay.id} label={formatMoney(pay.amount, doc.currency)} /> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {doc.paidAt ? (
                  <>
                    <p>
                      <span className="font-medium text-ink">{formatMoney(doc.paidAmount ?? doc.total, doc.currency)}</span> paid {DATE.format(doc.paidAt)}
                      {doc.paymentMethod && !doc.payments.length ? ` by ${methodLabel(doc.paymentMethod)}` : ""}
                    </p>
                    {doc.paymentReference && !doc.payments.length ? <p className="text-muted">Reference: {doc.paymentReference}</p> : null}
                    {canManage && !doc.payments.length ? <ClearPaymentButton {...p} /> : null}
                  </>
                ) : doc.amountPaid > 0 ? (
                  <p>
                    <span className="font-medium text-ink">{formatMoney(doc.amountPaid, doc.currency)}</span> paid of {formatMoney(doc.total, doc.currency)} ·{" "}
                    <span className="font-medium text-ink">{formatMoney(left, doc.currency)}</span> left
                  </p>
                ) : null}
                {doc.paidAt ? null : canManage ? (
                  <>
                    {doc.paymentLink ? (
                      <p className="text-muted">
                        Online payment is on: the client sees a Pay button{kind === "invoice" ? "" : ` after they ${kind === "contract" ? "sign" : "accept"}`}. It turns paid by itself when Razorpay confirms the payment.
                      </p>
                    ) : null}
                  <FormDialog trigger="Record a payment" triggerVariant="secondary" title="Record a payment" description={kind === "invoice" ? "For a bank transfer, UPI, cash or cheque. Record part of the total or all of it; the invoice turns paid once payments add up to its total." : "For a bank transfer, UPI, cash or cheque."} action={recordPaymentAction.bind(null, subAccountId, doc.id)} submitLabel="Record payment" plusIcon={false}>
                    <SelectField label="Paid by" name="method" defaultValue="bank">
                      {PAYMENT_METHODS.filter((m) => m !== "razorpay").map((m) => (
                        <option key={m} value={m}>
                          {PAYMENT_METHOD_LABEL[m]}
                        </option>
                      ))}
                    </SelectField>
                    <Field label="Amount (₹)" name="amount" inputMode="decimal" defaultValue={((kind === "invoice" ? due || left : doc.total) / 100).toFixed(2)} hint={kind === "invoice" && left < doc.total ? `${formatMoney(left, doc.currency)} left` : undefined} />
                    <Field label="Paid on" name="paidOn" type="date" defaultValue={today()} max={today()} />
                    <Field label="Reference" name="reference" hint="optional" maxLength={200} placeholder="UTR or cheque number" />
                  </FormDialog>
                  </>
                ) : (
                  doc.amountPaid > 0 ? null : <p className="text-muted">Not paid yet.</p>
                )}
              </CardBody>
            </Card>
          ) : null}

          {kind === "invoice" && status !== "void" && status !== "draft" && !doc.paidAt && (settings.remindersEnabled || doc.remindersSent.length) ? (
            <Card data-document-reminders="">
              <CardHeader title="Payment reminders" />
              <CardBody className="space-y-2 text-sm">
                {nextDue ? (
                  <p className={overdue ? "font-medium text-danger" : "text-muted"}>
                    {overdue ? "Overdue: was due " : "Due "}
                    {SHORT_DATE.format(new Date(`${nextDue}T12:00:00+05:30`))}
                  </p>
                ) : (
                  <p className="text-muted">No due date, so no reminders.</p>
                )}
                {!doc.reminders ? (
                  <p className="text-muted">Turned off for this invoice.</p>
                ) : !settings.remindersEnabled ? (
                  <p className="text-muted">Turned off in Document settings.</p>
                ) : nextDue ? (
                  <p className="text-muted">Emailed to the client {settings.reminderDays.map(reminderDayLabel).join(", ")}, from 9 am.</p>
                ) : null}
                {doc.remindersSent.length ? (
                  <ul className="divide-y divide-line">
                    {doc.remindersSent.map((r) => (
                      <li key={r.id} className="py-1.5">
                        Sent {DATE.format(r.sentAt)} <span className="text-muted">({reminderDayLabel(r.offsetDays)}, {formatMoney(r.amount, doc.currency)})</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </CardBody>
            </Card>
          ) : null}

          {rec.recurring ? (
            <Card>
              <CardHeader title={rec.recurring.error === undefined && rec.recurring.billing === "instalments" ? "Instalments" : "Subscription"} />
              <CardBody className="space-y-2 text-sm">
                {rec.recurring.error !== undefined ? (
                  <p className="text-danger">{rec.recurring.error}, so it can&apos;t be paid online.</p>
                ) : (
                  <>
                    <p>
                      <span className="font-medium text-ink">{formatMoney(rec.recurring.amount, doc.currency)}</span> {everyLabel(rec.recurring.interval, rec.recurring.intervalCount)}
                      {rec.recurring.totalCount ? `, ${rec.recurring.totalCount} payments` : ", until cancelled"}
                      {rec.recurring.oneTime > 0 ? `. First payment ${formatMoney(rec.recurring.firstAmount, doc.currency)} with the one-time items.` : "."}
                    </p>
                    {rec.subscription ? (
                      <p>
                        {SUBSCRIPTION_STATUSES[rec.subscription.status as keyof typeof SUBSCRIPTION_STATUSES] ?? rec.subscription.status} · {rec.subscription.paidCount} paid
                        {rec.subscription.currentPeriodEnd ? ` · next ${DATE.format(rec.subscription.currentPeriodEnd)}` : ""}.{" "}
                        <Link href={`/s/${subAccountId}/payments`} className="text-brand hover:underline">
                          Subscriptions
                        </Link>
                      </p>
                    ) : (
                      <p className="text-muted">
                        {doc.paymentLink
                          ? `When the client pays online, a Razorpay subscription starts and charges them ${everyLabel(rec.recurring.interval, rec.recurring.intervalCount)}. Each charge makes a paid invoice with the next number, emailed to them.`
                          : "Turn on the Razorpay payment link so the client can start the subscription online. Each charge then makes a paid invoice."}
                      </p>
                    )}
                  </>
                )}
              </CardBody>
            </Card>
          ) : null}

          {canManage && CONVERTS_TO[kind].length && status !== "void" ? (
            <Card>
              <CardHeader title="Next step" description="A new draft with the same client, lines and GST setting." />
              <CardBody className="flex flex-wrap gap-2">
                {CONVERTS_TO[kind].map((to) => (
                  <ConvertButton key={to} {...p} to={to} />
                ))}
              </CardBody>
            </Card>
          ) : null}

          {doc.source || doc.derived.length ? (
            <Card>
              <CardHeader title="Related" />
              <CardBody>
                <ul className="space-y-1 text-sm">
                  {[...(doc.source ? [{ ...doc.source, label: "Made from" }] : []), ...doc.derived.map((d) => ({ ...d, label: "Made into" }))].map((r) => (
                    <li key={r.id}>
                      <span className="text-muted">{r.label} </span>
                      <Link href={`${base}/${r.id}`} className="font-medium text-brand hover:underline">
                        {KIND_LABEL[r.kind as DocumentKind]} {r.number}
                      </Link>{" "}
                      <StatusBadge status={r.status} />
                    </li>
                  ))}
                </ul>
              </CardBody>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
