"use client";

import type { DocumentClient, DocumentField, DocumentLine } from "@asr/db";
import { CHOICE_KINDS, computeLines, DOCUMENT_FIELD_LABELS, DOCUMENT_FIELD_TYPES, DEFAULT_MAX_QTY, DOCUMENT_CURRENCIES, GST_RATES, scheduleParts, type DocumentKind, type LineInput, type ScheduleItem } from "@asr/core/document-math";
import { GST_STATES } from "@asr/core/gst-states";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Button, Card, CardBody, CardHeader, Checkbox, Field, Input, Label, Select, SelectField, Textarea } from "@/components/ui";
import type { ActionState } from "@/lib/actions";
import { LookFields, type LookValues } from "../look-fields";
import { DocumentText } from "./document-text";

type Product = { id: string; name: string; description: string | null; hsnSac: string | null; rate: number; unitPrice: number; billing: string; currency: string };

export type EditableDocument = {
  kind: DocumentKind;
  number: string;
  title: string | null;
  subtitle: string | null;
  /** Set on this document itself; null follows Document settings. */
  look: LookValues;
  issueDate: string;
  dueDate: string | null;
  gstMode: string;
  placeOfSupply: string | null;
  client: DocumentClient;
  lines: DocumentLine[];
  body: string | null;
  notes: string | null;
  terms: string | null;
  showBankDetails: boolean;
  requiresSignature: boolean;
  countersign?: boolean;
  fields?: DocumentField[];
  paymentLink: boolean;
  paymentSchedule?: ScheduleItem[] | null;
  reminders?: boolean;
  currency: string;
  sellerState: string | null;
};

/** A line as typed: the price in rupees (text), so "1,500.50" can be half-typed. */
type Row = {
  key: number;
  productId: string | null;
  name: string;
  description: string;
  hsnSac: string;
  qty: string;
  price: string;
  rate: number;
  /** Proposals and estimates: the client ticks it (ticked to start when "selected"). */
  optional: boolean;
  selected: boolean;
  /** Proposals and estimates: the client picks the quantity, up to maxQty (blank: 1000). */
  qtyEditable: boolean;
  maxQty: string;
};

const rupees = (paise: number) => (paise / 100).toFixed(2).replace(/\.00$/, "");
const toPaise = (v: string) => {
  const n = Number(v.replace(/[,\s₹]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
};

/** A field for the client as typed (a new one has no id yet: the server gives it one). */
type FieldRow = { key: number; id?: string; label: string; type: DocumentField["type"]; required: boolean };

/** A schedule part as typed. */
type Part = { key: number; percent: string; dueDate: string; label: string };

let nextKey = 1;
const part = (p: Partial<ScheduleItem> = {}): Part => ({ key: nextKey++, percent: p.percent ? String(p.percent) : "", dueDate: p.dueDate ?? "", label: p.label ?? "" });
const row = (l: Partial<LineInput> & { name: string }): Row => ({
  key: nextKey++,
  productId: l.productId ?? null,
  name: l.name,
  description: l.description ?? "",
  hsnSac: l.hsnSac ?? "",
  qty: String(l.qty ?? 1),
  price: rupees(l.unitPrice ?? 0),
  rate: l.rate ?? 18,
  optional: Boolean(l.optional),
  selected: Boolean(l.selected),
  qtyEditable: Boolean(l.qtyEditable),
  maxQty: l.maxQty ? String(l.maxQty) : "",
});

const states = Object.entries(GST_STATES);

/**
 * The document editor: client details, lines (any product's price can be changed for this client without touching the
 * product), GST or non-GST, and the text. Totals update as you type; the database works them out again on save.
 */
export function DocumentEditor({ doc, products, action, ai }: { doc: EditableDocument; products: Product[]; action: (s: ActionState, f: FormData) => Promise<ActionState>; ai?: { subAccountId: string; documentId: string } }) {
  const [rows, setRows] = useState<Row[]>(() => doc.lines.map((l) => row(l)));
  const [gstMode, setGstMode] = useState(doc.gstMode);
  const [clientState, setClientState] = useState(doc.client.stateCode ?? "");
  // The database fills in a place of supply when none was picked (the client's state, else ours). That default shows as
  // "The client's state", so it follows the State below; only a different state someone picked stays fixed.
  const [pos, setPos] = useState(() => {
    const p = doc.placeOfSupply ?? "";
    return p && p !== (doc.client.stateCode || doc.sellerState) ? p : "";
  });
  const gst = gstMode === "gst";
  const [currency, setCurrency] = useState(doc.currency);
  const money = new Intl.NumberFormat("en-IN", { style: "currency", currency });
  const [parts, setParts] = useState<Part[]>(() => (doc.paymentSchedule?.length ? doc.paymentSchedule.map((p) => part(p)) : []));
  const [fieldRows, setFieldRows] = useState<FieldRow[]>(() => (doc.fields ?? []).map((f) => ({ key: nextKey++, ...f })));
  const updateField = (key: number, patch: Partial<FieldRow>) => setFieldRows((fs) => fs.map((f) => (f.key === key ? { ...f, ...patch } : f)));

  const choices = CHOICE_KINDS.includes(doc.kind);
  const lines: LineInput[] = rows
    .filter((r) => r.name.trim())
    .map((r) => ({
      productId: r.productId,
      name: r.name.trim(),
      description: r.description.trim() || null,
      hsnSac: r.hsnSac.trim() || null,
      qty: Number(r.qty) || 0,
      unitPrice: toPaise(r.price),
      rate: r.rate,
      ...(choices && r.optional ? { optional: true, selected: r.selected } : {}),
      ...(choices && r.qtyEditable ? { qtyEditable: true, maxQty: Number(r.maxQty) || null } : {}),
    }));
  const effectivePos = pos || clientState || doc.sellerState;
  const { totals } = computeLines(lines, gst ? "gst" : "non_gst", doc.sellerState, effectivePos);
  const intra = !effectivePos || !doc.sellerState || effectivePos === doc.sellerState;

  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const addProduct = (id: string) => {
    const p = products.find((x) => x.id === id);
    if (p) setRows((rs) => [...rs, row({ productId: p.id, name: p.name, description: p.description, hsnSac: p.hsnSac, qty: 1, unitPrice: p.unitPrice, rate: p.rate || 18 })]);
  };
  const textKinds = doc.kind === "proposal" || doc.kind === "contract";
  const schedule: ScheduleItem[] = parts.map((p) => ({ percent: Number(p.percent) || 0, dueDate: p.dueDate, label: p.label.trim() || null }));
  const scheduleTotal = Math.round(schedule.reduce((a, p) => a + p.percent, 0) * 100) / 100;
  const amounts = scheduleParts(totals.total, schedule, 0);
  const updatePart = (key: number, patch: Partial<Part>) => setParts((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  return (
    <ActionForm action={action} successMessage="Saved." className="space-y-6">
      <input type="hidden" name="lines" value={JSON.stringify(lines)} />
      <Card>
        <CardHeader title="Details" />
        <CardBody className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Number" name="number" required maxLength={30} defaultValue={doc.number} hint="unique" />
          <Field label="Title" name="title" maxLength={200} defaultValue={doc.title ?? ""} hint="optional" />
          <Field label="Date" name="issueDate" type="date" required defaultValue={doc.issueDate} />
          <Field label={doc.kind === "invoice" ? "Due date" : doc.kind === "contract" ? "Start date" : "Valid until"} name="dueDate" type="date" defaultValue={doc.dueDate ?? ""} hint="optional" />
          <SelectField label="Tax" name="gstMode" value={gstMode} onChange={(e) => setGstMode(e.target.value)}>
            <option value="gst">GST bill</option>
            <option value="non_gst">Non-GST bill</option>
          </SelectField>
          <SelectField label="Currency" name="currency" value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {DOCUMENT_CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </SelectField>
          {gst ? (
            <SelectField label="Place of supply" name="placeOfSupply" value={pos} onChange={(e) => setPos(e.target.value)}>
              <option value="">The client&apos;s state</option>
              {states.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </SelectField>
          ) : (
            <input type="hidden" name="placeOfSupply" value={pos} />
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Look" description="For this document only. Left empty, it follows Document settings." />
        <CardBody>
          <input type="hidden" name="lookShown" value="1" />
          <LookFields scope="document" values={{ ...doc.look, subtitle: doc.subtitle }} />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Client" description="Filled from the contact and their company. Changes here apply to this document only." />
        <CardBody className="grid gap-4 sm:grid-cols-2">
          <Field label="Contact name" name="clientName" maxLength={200} defaultValue={doc.client.name ?? ""} />
          <Field label="Company / billing name" name="clientCompany" maxLength={200} defaultValue={doc.client.companyName ?? ""} />
          <Field label="Email" name="clientEmail" type="email" maxLength={200} defaultValue={doc.client.email ?? ""} />
          <Field label="Phone" name="clientPhone" type="tel" maxLength={40} defaultValue={doc.client.phone ?? ""} />
          <Field label="GSTIN" name="clientGstin" maxLength={20} defaultValue={doc.client.gstin ?? ""} hint="optional" />
          <Field label="PAN" name="clientPan" maxLength={10} defaultValue={doc.client.pan ?? ""} hint="optional" />
          <div className="sm:col-span-2">
            <Label htmlFor="clientAddress">Billing address</Label>
            <Textarea id="clientAddress" name="clientAddress" rows={2} maxLength={500} defaultValue={doc.client.address ?? ""} />
          </div>
          <SelectField label="State" name="clientState" value={clientState} onChange={(e) => setClientState(e.target.value)}>
            <option value="">—</option>
            {states.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </SelectField>
        </CardBody>
      </Card>

      {textKinds ? (
        <Card>
          <CardHeader title={doc.kind === "contract" ? "Agreement" : "Proposal"} description="Write plainly, or format it: ## heading, **bold**, - list, > highlight, --- divider, and Markdown tables. Add visual blocks with the buttons below. Notes and terms take the same." />
          <CardBody>
            {ai ? (
              <DocumentText subAccountId={ai.subAccountId} documentId={ai.documentId} kind={doc.kind === "contract" ? "contract" : "proposal"} initial={doc.body ?? ""} />
            ) : (
              <Textarea name="body" aria-label={doc.kind === "contract" ? "Agreement text" : "Proposal text"} rows={12} maxLength={50000} defaultValue={doc.body ?? ""} />
            )}
          </CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHeader
          title="Lines"
          description={`Prices are before GST. Change any price, quantity or description for this client; the product's own price stays as it is.${choices ? " Mark a line optional to let the client tick or untick it, or let them pick its quantity, when they accept." : ""}`}
          actions={
            products.length ? (
              <Select aria-label="Add a product" className="w-auto" value="" onChange={(e) => addProduct(e.target.value)}>
                <option value="">Add a product…</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.billing !== "one_time" ? " (recurring)" : ""}
                    {p.currency !== currency ? ` (priced in ${p.currency})` : ""}
                  </option>
                ))}
              </Select>
            ) : null
          }
        />
        <CardBody className="space-y-3">
          {rows.length === 0 ? <p className="text-sm text-muted">No lines yet.</p> : null}
          {rows.map((r, i) => {
            const amount = Math.round((Number(r.qty) || 0) * toPaise(r.price));
            return (
              <fieldset key={r.key} className="grid gap-2 rounded-lg border border-line p-3 sm:grid-cols-12">
                <legend className="sr-only">Line {i + 1}</legend>
                <Input className="sm:col-span-5" aria-label={`Line ${i + 1} item`} placeholder="Item" maxLength={200} value={r.name} onChange={(e) => update(r.key, { name: e.target.value })} />
                <Input className="sm:col-span-2" aria-label={`Line ${i + 1} quantity`} inputMode="decimal" value={r.qty} onChange={(e) => update(r.key, { qty: e.target.value })} />
                <Input className="sm:col-span-2" aria-label={`Line ${i + 1} unit price in ${currency === "INR" ? "rupees" : currency}`} inputMode="decimal" placeholder="Price" value={r.price} onChange={(e) => update(r.key, { price: e.target.value })} />
                {gst ? (
                  <Select className="sm:col-span-2" aria-label={`Line ${i + 1} GST rate`} value={String(r.rate)} onChange={(e) => update(r.key, { rate: Number(e.target.value) })}>
                    {[...new Set([...GST_RATES, r.rate])].sort((a, b) => a - b).map((n) => (
                      <option key={n} value={n}>
                        {n}% GST
                      </option>
                    ))}
                  </Select>
                ) : (
                  <span className="hidden sm:col-span-2 sm:block" />
                )}
                <Button type="button" variant="ghost" size="sm" className="sm:col-span-1" aria-label={`Remove line ${i + 1}`} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
                  <Trash2 />
                </Button>
                <Input className="sm:col-span-8" aria-label={`Line ${i + 1} description`} placeholder="Description (optional)" maxLength={2000} value={r.description} onChange={(e) => update(r.key, { description: e.target.value })} />
                {gst ? (
                  <Input className="sm:col-span-2" aria-label={`Line ${i + 1} HSN or SAC`} placeholder="HSN/SAC" maxLength={8} value={r.hsnSac} onChange={(e) => update(r.key, { hsnSac: e.target.value })} />
                ) : (
                  <span className="hidden sm:col-span-2 sm:block" />
                )}
                <p className="self-center text-right text-sm tabular-nums text-muted sm:col-span-2">
                  {choices && r.optional && !r.selected ? <span className="mr-1 text-xs">(not in total)</span> : null}
                  {money.format(amount / 100)}
                </p>
                {choices ? (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm sm:col-span-12">
                    <label className="flex items-center gap-1.5">
                      <input type="checkbox" className="size-4" checked={r.optional} onChange={(e) => update(r.key, { optional: e.target.checked, selected: e.target.checked ? true : r.selected })} aria-label={`Line ${i + 1} optional`} />
                      Optional (the client can untick it)
                    </label>
                    {r.optional ? (
                      <label className="flex items-center gap-1.5">
                        <input type="checkbox" className="size-4" checked={r.selected} onChange={(e) => update(r.key, { selected: e.target.checked })} aria-label={`Line ${i + 1} ticked to start`} />
                        Ticked to start
                      </label>
                    ) : null}
                    <label className="flex items-center gap-1.5">
                      <input type="checkbox" className="size-4" checked={r.qtyEditable} onChange={(e) => update(r.key, { qtyEditable: e.target.checked })} aria-label={`Line ${i + 1} client picks quantity`} />
                      The client picks the quantity
                    </label>
                    {r.qtyEditable ? (
                      <label className="flex items-center gap-1.5">
                        up to
                        <Input className="w-24" aria-label={`Line ${i + 1} most the client can pick`} inputMode="numeric" placeholder={String(DEFAULT_MAX_QTY)} value={r.maxQty} onChange={(e) => update(r.key, { maxQty: e.target.value })} />
                      </label>
                    ) : null}
                  </div>
                ) : null}
              </fieldset>
            );
          })}
          <Button type="button" variant="secondary" size="sm" onClick={() => setRows((rs) => [...rs, row({ name: "", unitPrice: 0, rate: 18 })])}>
            <Plus /> Add a line
          </Button>
          <dl className="ml-auto w-full max-w-xs space-y-1 pt-2 text-sm">
            <div className="flex justify-between">
              <dt>{gst ? "Taxable value" : "Subtotal"}</dt>
              <dd className="tabular-nums">{money.format(totals.subtotal / 100)}</dd>
            </div>
            {gst && intra ? (
              <>
                <div className="flex justify-between"><dt>CGST</dt><dd className="tabular-nums">{money.format(totals.cgst / 100)}</dd></div>
                <div className="flex justify-between"><dt>SGST</dt><dd className="tabular-nums">{money.format(totals.sgst / 100)}</dd></div>
              </>
            ) : gst ? (
              <div className="flex justify-between"><dt>IGST</dt><dd className="tabular-nums">{money.format(totals.igst / 100)}</dd></div>
            ) : null}
            <div className="flex justify-between border-t border-line pt-1 font-semibold text-ink">
              <dt>Total</dt>
              <dd className="tabular-nums">{money.format(totals.total / 100)}</dd>
            </div>
          </dl>
        </CardBody>
      </Card>

      {doc.kind === "invoice" ? (
        <Card data-schedule-editor="">
          <CardHeader title="Payment schedule" description="Split the total into parts due by dates, like 50% now and 50% on delivery. The client's Pay button pays the next part." />
          <CardBody className="space-y-3">
            <input type="hidden" name="paymentSchedule" value={parts.length ? JSON.stringify(schedule) : "null"} />
            {parts.length === 0 ? (
              <>
                <p className="text-sm text-muted">Paid in one go. Payments can still be recorded in parts.</p>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setParts([part({ percent: 50, dueDate: doc.issueDate, label: "Advance" }), part({ percent: 50, dueDate: doc.dueDate ?? doc.issueDate, label: "Balance" })])}
                >
                  <Plus /> Split into parts
                </Button>
              </>
            ) : (
              <>
                {parts.map((p, i) => (
                  <fieldset key={p.key} className="grid items-center gap-2 sm:grid-cols-12">
                    <legend className="sr-only">Part {i + 1}</legend>
                    <Input className="sm:col-span-4" aria-label={`Part ${i + 1} name`} placeholder={`Part ${i + 1}`} maxLength={60} value={p.label} onChange={(e) => updatePart(p.key, { label: e.target.value })} />
                    <div className="flex items-center gap-1 sm:col-span-2">
                      <Input aria-label={`Part ${i + 1} percent`} inputMode="decimal" value={p.percent} onChange={(e) => updatePart(p.key, { percent: e.target.value })} />
                      <span className="text-sm text-muted">%</span>
                    </div>
                    <Input className="sm:col-span-3" type="date" aria-label={`Part ${i + 1} due date`} value={p.dueDate} onChange={(e) => updatePart(p.key, { dueDate: e.target.value })} />
                    <p className="text-right text-sm tabular-nums text-muted sm:col-span-2">{money.format((amounts?.[i]?.amount ?? 0) / 100)}</p>
                    <Button type="button" variant="ghost" size="sm" className="sm:col-span-1" aria-label={`Remove part ${i + 1}`} onClick={() => setParts((ps) => (ps.length <= 2 ? [] : ps.filter((x) => x.key !== p.key)))}>
                      <Trash2 />
                    </Button>
                  </fieldset>
                ))}
                <div className="flex flex-wrap items-center gap-3">
                  {parts.length < 12 ? (
                    <Button type="button" variant="secondary" size="sm" onClick={() => setParts((ps) => [...ps, part({ dueDate: ps.at(-1)?.dueDate })])}>
                      <Plus /> Add a part
                    </Button>
                  ) : null}
                  <p className={scheduleTotal === 100 ? "text-sm text-muted" : "text-sm text-danger"}>
                    {scheduleTotal === 100 ? "Adds up to 100%." : `Adds up to ${scheduleTotal}%; it needs to add up to 100%.`}
                  </p>
                </div>
              </>
            )}
          </CardBody>
        </Card>
      ) : null}

      {doc.kind !== "invoice" ? (
        <Card data-document-fields="">
          <CardHeader title="Fields for the client" />
          <CardBody className="space-y-3">
            <input type="hidden" name="fields" value={JSON.stringify(fieldRows.map(({ id, label, type, required }) => ({ ...(id ? { id } : {}), label: label.trim(), type, required })))} />
            <p className="text-sm text-muted">
              Ask the client for details when they {doc.kind === "contract" ? "sign" : "accept"}: a company name, a start date, their initials on a clause, a box to tick. Their answers show on the {doc.kind}.
            </p>
            {fieldRows.map((f, i) => (
              <div key={f.key} className="grid items-end gap-2 sm:grid-cols-[1fr_12rem_auto_auto]" data-document-field="">
                <Field label={`Field ${i + 1} label`} name={`docFieldLabel${f.key}`} value={f.label} maxLength={80} placeholder="e.g. Company name" onChange={(e) => updateField(f.key, { label: e.target.value })} />
                <SelectField label={`Field ${i + 1} type`} name={`docFieldType${f.key}`} value={f.type} onChange={(e) => updateField(f.key, { type: e.target.value as DocumentField["type"] })}>
                  {DOCUMENT_FIELD_TYPES.map((t) => (
                    <option key={t} value={t}>{DOCUMENT_FIELD_LABELS[t]}</option>
                  ))}
                </SelectField>
                <Checkbox label="Required" aria-label={`Field ${i + 1} required`} checked={f.required} onChange={(e) => updateField(f.key, { required: e.target.checked })} />
                <Button type="button" variant="ghost" size="sm" aria-label={`Remove field ${i + 1}`} onClick={() => setFieldRows((fs) => fs.filter((x) => x.key !== f.key))}>
                  <Trash2 />
                </Button>
              </div>
            ))}
            {fieldRows.length < 20 ? (
              <Button type="button" variant="secondary" size="sm" onClick={() => setFieldRows((fs) => [...fs, { key: nextKey++, label: "", type: "text", required: true }])}>
                <Plus /> Add a field
              </Button>
            ) : null}
          </CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHeader title="Notes, terms and payment" />
        <CardBody className="space-y-4">
          <div>
            <Label htmlFor="notes" hint="optional">Notes</Label>
            <Textarea id="notes" name="notes" rows={2} maxLength={5000} defaultValue={doc.notes ?? ""} />
          </div>
          <div>
            <Label htmlFor="terms" hint="optional">Terms</Label>
            <Textarea id="terms" name="terms" rows={4} maxLength={20000} defaultValue={doc.terms ?? ""} />
          </div>
          <div className="flex flex-col gap-2">
            <Checkbox name="showBankDetails" label="Show our bank details (pay by bank transfer or UPI)" defaultChecked={doc.showBankDetails} />
            {doc.kind !== "proposal" ? (
              <>
                <input type="hidden" name="paymentLinkShown" value="1" />
                <Checkbox
                  name="paymentLink"
                  label={`Add ${currency === "INR" ? "a Razorpay" : "an online"} payment link (the client can pay online${doc.kind === "invoice" ? "" : ` once they ${doc.kind === "contract" ? "sign" : "accept"}`})`}
                  defaultChecked={doc.paymentLink}
                />
              </>
            ) : null}
            <input type="hidden" name="remindersShown" value="1" />
            {doc.kind === "invoice" ? (
              <Checkbox name="reminders" label="Send payment reminders (on the days set in Document settings, while it's unpaid)" defaultChecked={doc.reminders ?? true} />
            ) : (
              <Checkbox name="reminders" label={`Send reminders to ${doc.kind === "contract" ? "sign" : "accept"} (as set in Document settings, until everyone has answered)`} defaultChecked={doc.reminders ?? true} />
            )}
            {doc.kind !== "invoice" && doc.kind !== "contract" ? (
              <>
                <input type="hidden" name="requiresSignatureShown" value="1" />
                <Checkbox name="requiresSignature" label="Ask the client to sign when they accept" defaultChecked={doc.requiresSignature} />
              </>
            ) : null}
            {doc.kind !== "invoice" ? (
              <>
                <input type="hidden" name="countersignShown" value="1" />
                <Checkbox
                  name="countersign"
                  label={`We sign it too (countersign in the app once it's out${doc.kind === "contract" ? "" : "; needs the client's signature"})`}
                  defaultChecked={doc.countersign ?? false}
                />
              </>
            ) : null}
          </div>
        </CardBody>
      </Card>
      <SubmitButton>Save</SubmitButton>
    </ActionForm>
  );
}
