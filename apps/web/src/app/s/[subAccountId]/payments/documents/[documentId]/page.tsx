import { documentContactChoices, documentLink, documentSignReminders, listDocumentSigners, signerLink, documentProductChoices, documentRecurring, listDocumentTemplates, formatMoney, reminderDayLabel, SUBSCRIPTION_STATUSES, getBillingSettings, filledDocument, getDocument, type DocumentKind, type PublicDocument, oneByOne, visibleModules } from "@asr/core";
import { CONVERTS_TO, dueNow, everyLabel, isOverdue, KIND_LABEL, nextDueDate, PAYMENT_METHOD_LABEL, PAYMENT_METHODS, type DocumentStatus, type PaymentMethod } from "@asr/core/document-math";
import { ArrowLeft, Download, ExternalLink, Eye } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { DocumentView } from "@/components/billing-doc/document-view";
import { CopyLink } from "@/components/copy-link";
import { FormDialog } from "@/components/form-dialog";
import { buttonClass, Card, CardBody, CardHeader, Field, Label, PageHeader, SelectField, Textarea } from "@/components/ui";
import { audienceOrigin } from "@/lib/audience-origin";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { addSignerAction, countersignAction, publishDocumentAction, recordPaymentAction, saveAsTemplateAction, sendDocumentAction, sendToSignerAction, updateDocumentAction } from "../actions";
import { StatusBadge } from "../status-badge";
import { ClearPaymentButton, ConvertButton, DeleteButton, RefreshClientButton, RemovePaymentButton, VoidButton } from "./document-buttons";
import { DocumentEditor } from "./document-editor";
import { CountersignFields, RemoveSignerButton } from "./signer-parts";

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
  const [[doc, settings, rec], products, templates, signers, contactChoices, signReminders] = await Promise.all([
    loaded(),
    canManage ? asUser((tx) => documentProductChoices(tx, subAccountId)) : [],
    canManage ? asUser((tx) => listDocumentTemplates(tx, subAccountId)) : [],
    asUser((tx) => listDocumentSigners(tx, documentId)),
    canManage ? asUser((tx) => documentContactChoices(tx, subAccountId)) : [],
    asUser((tx) => documentSignReminders(tx, documentId)),
  ]);
  if (!doc) notFound();
  const base = `/s/${subAccountId}/payments/documents`;
  const kind = doc.kind as DocumentKind;
  const status = doc.status as DocumentStatus;
  const out = status === "sent" || status === "viewed";
  // Once anyone has signed, nothing on it can change (the database refuses too).
  const anySigned = out && Boolean(doc.signature || doc.countersignedAt || signers.some((s) => s.signedAt));
  const editable = canManage && EDITABLE.includes(status) && !anySigned;
  const multiSign = doc.requiresSignature && (doc.countersign || signers.length > 0);
  const signersEditable = canManage && kind !== "invoice" && doc.requiresSignature && (status === "draft" || status === "declined" || (out && !anySigned));
  const dealHref = doc.dealId && visibleModules(ctx.level, ctx.modules).some((m) => m.key === "opportunities") ? `/s/${subAccountId}/opportunities?deal=${doc.dealId}` : null;
  const origin = await audienceOrigin(subAccountId);
  const seller = doc.seller;
  const link = status !== "draft" ? documentLink(origin, doc.id) : null;
  const p = { subAccountId, documentId: doc.id };
  const payable = kind !== "proposal" && status !== "void";
  const due = doc.paidAt ? 0 : dueNow(doc.total, doc.paymentSchedule, doc.amountPaid);
  const left = doc.paidAt ? 0 : Math.max(0, doc.total - doc.amountPaid);
  const nextDue = nextDueDate(doc);
  const overdue = isOverdue(doc);
  const methodLabel = (m: string | null) => (m ? (PAYMENT_METHOD_LABEL[m as PaymentMethod]?.toLowerCase() ?? m) : "");

  // Only shown where there's no editor; a draft's merge fields are filled when it's sent.
  const filled = !editable && status === "draft" ? await asUser((tx) => filledDocument(tx, doc)) : null;
  const view: PublicDocument = {
    ...doc,
    ...filled,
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
    signing: multiSign
      ? {
          clientSigned: Boolean(doc.signature),
          signers: signers.map((s) => ({ name: s.name, signedAt: s.signedAt?.toISOString() ?? null, signerName: s.signerName, signature: s.signature })),
          countersign: doc.countersign,
          countersignedAt: doc.countersignedAt?.toISOString() ?? null,
          countersignerName: doc.countersignerName,
          countersignature: doc.countersignature,
        }
      : null,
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
          <>
            <a href={`${base}/${doc.id}/pdf`} download className={buttonClass("secondary")}>
              <Download /> Download PDF
            </a>
            {editable ? (
              <Link href={`${base}/${doc.id}/preview`} className={buttonClass("secondary")}>
                <Eye /> Preview
              </Link>
            ) : null}
            {canManage ? (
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
            ) : null}
          </>
        }
      />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {editable ? (
            <DocumentEditor
              doc={{ ...doc, kind, client: doc.client, sellerState: seller.stateCode ?? null }}
              products={products}
              action={updateDocumentAction.bind(null, subAccountId, doc.id)}
              ai={{ subAccountId, documentId: doc.id }}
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
              {kind !== "invoice" && out ? (
                <div className="text-muted" data-sign-reminders="">
                  {!settings.signRemindersEnabled ? (
                    <p>Reminders to {doc.requiresSignature ? "sign" : "accept"} are off in Document settings.</p>
                  ) : !doc.reminders ? (
                    <p>Reminders to {doc.requiresSignature ? "sign" : "accept"} are off for this {kind}.</p>
                  ) : (
                    <p>
                      Reminders to {doc.requiresSignature ? "sign" : "accept"}: every {settings.signReminderEvery === 1 ? "day" : `${settings.signReminderEvery} days`}, up to {settings.signReminderMax} per person.
                    </p>
                  )}
                  {signReminders.length ? (
                    <ul className="mt-1 space-y-0.5">
                      {signReminders.map((r) => (
                        <li key={r.id}>
                          Reminder {r.n} to {r.signerId ? (signers.find((x) => x.id === r.signerId)?.name ?? "a signer") : doc.client.name || "the client"} sent {DATE.format(r.sentAt)}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
              {doc.respondedAt ? (
                <p className="text-muted">
                  {status === "declined" ? "Declined" : status === "signed" ? `Signed by ${doc.signerName}` : "Accepted"} {DATE.format(doc.respondedAt)}
                  {doc.signerIp ? ` (IP ${doc.signerIp})` : ""}
                </p>
              ) : null}
              {editable && doc.contactId ? <RefreshClientButton {...p} /> : null}
            </CardBody>
          </Card>

          {kind !== "invoice" && doc.requiresSignature && (multiSign || signersEditable) ? (
            <Card data-document-signers="">
              <CardHeader title="Signers" description={multiSign ? "It's signed once everyone below has signed." : "Add people who sign it too, each on their own link."} />
              <CardBody className="space-y-3 text-sm">
                <ul className="divide-y divide-line">
                  <li className="flex items-center justify-between gap-2 py-1.5">
                    <span>
                      <span className="font-medium text-ink">{doc.client.name || doc.client.companyName || "The client"}</span> <span className="text-muted">(client, main link)</span>
                    </span>
                    <span className={doc.signature ? "text-success" : "text-muted"}>{doc.signature ? "Signed" : "Not yet"}</span>
                  </li>
                  {signers.map((s) => (
                    <li key={s.id} className="space-y-1.5 py-1.5" data-signer={s.name}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-ink">{s.name}</span>
                        <span className="flex items-center gap-1">
                          <span className={s.signedAt ? "text-success" : "text-muted"}>{s.signedAt ? `Signed ${DATE.format(s.signedAt)}` : "Not yet"}</span>
                          {signersEditable ? <RemoveSignerButton subAccountId={subAccountId} documentId={doc.id} signerId={s.id} name={s.name} /> : null}
                        </span>
                      </div>
                      {out && !s.signedAt && canManage ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <CopyLink url={signerLink(origin, s.id)} label={`${s.name}'s link`} />
                          {s.contactId ? (
                            <FormDialog trigger="Send" triggerVariant="secondary" triggerSize="sm" plusIcon={false} triggerLabel={`Send ${s.name} their link`} title={`Send ${s.name} their link`} description="They get a message with their own link to read and sign it." action={sendToSignerAction.bind(null, subAccountId, doc.id, s.id)} submitLabel="Send">
                              <SelectField label="Send by" name="channel" defaultValue={s.email ? "email" : "whatsapp_qr"}>
                                <option value="email">Email</option>
                                <option value="whatsapp_qr">WhatsApp (QR)</option>
                                <option value="whatsapp">WhatsApp API (within 24 hours of their last message)</option>
                              </SelectField>
                            </FormDialog>
                          ) : null}
                        </div>
                      ) : null}
                    </li>
                  ))}
                  {doc.countersign ? (
                    <li className="flex items-center justify-between gap-2 py-1.5">
                      <span>
                        <span className="font-medium text-ink">{seller.businessName || "Us"}</span> <span className="text-muted">(countersign)</span>
                      </span>
                      <span className={doc.countersignedAt ? "text-success" : "text-muted"}>{doc.countersignedAt ? `Signed by ${doc.countersignerName}` : "Not yet"}</span>
                    </li>
                  ) : null}
                </ul>
                {doc.countersign && out && !doc.countersignedAt && canManage ? (
                  <FormDialog trigger="Countersign" plusIcon={false} title={`Countersign ${KIND_LABEL[kind].toLowerCase()} ${doc.number}`} description="Sign it for your business. It's signed once everyone has signed." action={countersignAction.bind(null, subAccountId, doc.id)} submitLabel="Sign">
                    <CountersignFields defaultName={settings.defaultSignerName ?? ""} savedSignature={settings.signatureImageUrl} savedStamp={settings.stampImageUrl} />
                  </FormDialog>
                ) : null}
                {signersEditable && signers.length < 5 ? (
                  <FormDialog trigger="Add signer" triggerVariant="secondary" triggerSize="sm" title="Add a signer" description="A contact who signs it too, on their own link. Up to 5." action={addSignerAction.bind(null, subAccountId, doc.id)} submitLabel="Add">
                    <SelectField label="Contact" name="contactId" defaultValue="" required>
                      <option value="">Pick a contact</option>
                      {contactChoices
                        .filter((c) => c.id !== doc.contactId && !signers.some((s) => s.contactId === c.id))
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                            {c.detail ? ` (${c.detail})` : ""}
                          </option>
                        ))}
                    </SelectField>
                  </FormDialog>
                ) : null}
                {anySigned ? <p className="text-muted">Someone has signed, so it can&apos;t be changed now.</p> : null}
              </CardBody>
            </Card>
          ) : null}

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
                    <Field label={`Amount (${doc.currency === "INR" ? "₹" : doc.currency})`} name="amount" inputMode="decimal" defaultValue={((kind === "invoice" ? due || left : doc.total) / 100).toFixed(2)} hint={kind === "invoice" && left < doc.total ? `${formatMoney(left, doc.currency)} left` : undefined} />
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

          {doc.source || doc.derived.length || dealHref ? (
            <Card>
              <CardHeader title="Related" />
              <CardBody>
                <ul className="space-y-1 text-sm">
                  {dealHref ? (
                    <li>
                      <span className="text-muted">Made for </span>
                      <Link href={dealHref} className="font-medium text-brand hover:underline">
                        a deal
                      </Link>
                    </li>
                  ) : null}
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
