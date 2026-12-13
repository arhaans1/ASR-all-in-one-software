// The Payments page's per-row dialogs as they were written in page.tsx before row-dialogs.tsx (copied unchanged,
// with the page's variables as arguments), for payments-dialogs.test.ts.
import { formatMoney, PAYMENT_PROVIDERS, SALES_ROLES } from "@asr/core";
import { FormDialog } from "@/components/form-dialog";
import { Checkbox, Field, Label, SelectField, Textarea } from "@/components/ui";
import { GstFields } from "../src/app/s/[subAccountId]/payments/gst-fields";

/* eslint-disable @typescript-eslint/no-explicit-any */
export function LegacyProductDialogs({ p, items, courseList, communityList, communityLabel, profileHref, tax, a }: any) {
  return (
    <>
                        {p.billing === "one_time" ? (
                        <FormDialog
                          trigger="Order bump"
                          triggerVariant="ghost"
                          title={`Order bump for ${p.name}`}
                          description="A tick-box on the checkout page that adds a second product to the same payment. It must use the same currency and payment provider."
                          action={a.bump}
                          submitLabel="Save"
                        >
                          <SelectField label="Offer" name="bumpProductId" defaultValue={p.bumpProductId ?? ""}>
                            <option value="">No order bump</option>
                            {items
                              .filter((b: any) => b.id !== p.id && b.billing === "one_time" && b.currency === p.currency && b.provider === p.provider && (b.status === "active" || b.id === p.bumpProductId))
                              .map((b: any) => <option key={b.id} value={b.id}>{b.name} (+{formatMoney(b.amount, b.currency)})</option>)}
                          </SelectField>
                          <Field label="Headline" name="headline" defaultValue={p.bumpHeadline ?? ""} maxLength={200} hint="optional" placeholder="Yes! Add the workbook for just ₹199" />
                          <div>
                            <Label htmlFor={`bd-${p.id}`} hint="optional">Why they want it</Label>
                            <Textarea id={`bd-${p.id}`} name="description" defaultValue={p.bumpDescription ?? ""} maxLength={1000} rows={3} placeholder="One or two lines on what it adds." />
                          </div>
                        </FormDialog>
                        ) : null}
                        {p.billing === "one_time" ? (
                        <FormDialog
                          trigger="Upsell"
                          triggerVariant="ghost"
                          title={`Upsell and downsell after ${p.name}`}
                          description="Shown after the payment, before the thank-you page. The upsell first; if they say no, the downsell. With Stripe, yes charges the card they just used (one click); with Razorpay, a checkout opens with their details filled in. Both must be one-time products with the same currency and payment provider."
                          action={a.offers}
                          submitLabel="Save"
                        >
                          {(["upsell", "downsell"] as const).map((step) => {
                            const current = step === "upsell" ? p.upsellProductId : p.downsellProductId;
                            return (
                              <div key={step} className="space-y-3 rounded-lg border border-line p-3">
                                <SelectField label={step === "upsell" ? "Upsell" : "Downsell (if they say no)"} name={`${step}ProductId`} defaultValue={current ?? ""}>
                                  <option value="">{step === "upsell" ? "No upsell" : "No downsell"}</option>
                                  {items
                                    .filter((b: any) => b.id !== p.id && b.billing === "one_time" && b.currency === p.currency && b.provider === p.provider && (b.status === "active" || b.id === current))
                                    .map((b: any) => <option key={b.id} value={b.id}>{b.name} ({formatMoney(b.amount, b.currency)})</option>)}
                                </SelectField>
                                <Field
                                  label="Headline"
                                  name={`${step}Headline`}
                                  defaultValue={(step === "upsell" ? p.upsellHeadline : p.downsellHeadline) ?? ""}
                                  maxLength={200}
                                  hint="optional"
                                  placeholder={step === "upsell" ? "Wait! Get the VIP recordings for just ₹999" : "Not ready for VIP? Get the replay for ₹299"}
                                />
                                <div>
                                  <Label htmlFor={`${step}-${p.id}`} hint="optional, else the product's description">Why they want it</Label>
                                  <Textarea id={`${step}-${p.id}`} name={`${step}Description`} defaultValue={(step === "upsell" ? p.upsellDescription : p.downsellDescription) ?? ""} maxLength={2000} rows={3} />
                                </div>
                              </div>
                            );
                          })}
                        </FormDialog>
                        ) : null}
                        {courseList.length || communityList.length ? (
                          <FormDialog
                            trigger="Access"
                            triggerVariant="ghost"
                            title={`What ${p.name} gives`}
                            description="Buying it gives the course (which brings its group) and/or a community or group. Cancelling, refunds with access removal and subscriptions ending take it away. Changes apply to new buyers; people who already bought keep what they have."
                            action={a.access}
                            submitLabel="Save"
                          >
                            <SelectField label="Course" name="courseId" defaultValue={p.courseId ?? ""}>
                              <option value="">No course</option>
                              {courseList.map((c: any) => <option key={c.id} value={c.id}>{c.title}</option>)}
                            </SelectField>
                            <SelectField label="Community or group" name="communityId" defaultValue={p.communityId ?? ""}>
                              <option value="">None (a course brings its own group)</option>
                              {communityList.map((c: any) => <option key={c.id} value={c.id}>{communityLabel(c)}</option>)}
                            </SelectField>
                          </FormDialog>
                        ) : null}
                        <FormDialog
                          trigger="GST"
                          triggerVariant="ghost"
                          title={`GST for ${p.name}`}
                          description="Invoices are issued automatically when a GST product is paid, using the details in Settings."
                          action={a.gst}
                          submitLabel="Save"
                        >
                          <GstFields profileHref={profileHref} registered={tax.complete} rate={tax.gstRate} defaults={{ gstApplicable: p.gstApplicable, gstInclusive: p.gstInclusive, hsnSac: p.hsnSac }} />
                          {p.billing !== "one_time" ? <p className="text-xs text-muted">Changing GST on a subscription applies to new buyers. Existing subscriptions keep charging what they started with.</p> : null}
                        </FormDialog>
                        <FormDialog
                          trigger="Sales role"
                          triggerVariant="ghost"
                          title={`Sales role for ${p.name}`}
                          description="Used by the Revenue page to split sales into L1 offers, courses, upsells and order bumps. Leave it on automatic to work it out from your funnels and order bumps."
                          action={a.salesRole}
                          submitLabel="Save"
                        >
                          <SelectField label="Role" name="salesRole" defaultValue={p.salesRole ?? ""}>
                            <option value="">Automatic</option>
                            {Object.entries(SALES_ROLES).map(([k, v]) => (
                              <option key={k} value={k}>
                                {v}
                              </option>
                            ))}
                          </SelectField>
                        </FormDialog>
                        {p.billing === "subscription" ? (
                          <FormDialog
                            trigger="Plan group"
                            triggerVariant="ghost"
                            title={`Plan group for ${p.name}`}
                            description="Subscriptions with the same plan group (same provider and currency) can be switched between: a pricier plan straight away, with the provider charging the difference; a cheaper one from the next renewal."
                            action={a.planGroup}
                            submitLabel="Save"
                          >
                            <Field label="Plan group" name="planGroup" defaultValue={p.planGroup ?? ""} maxLength={60} placeholder="e.g. Membership" hint="empty: none" />
                          </FormDialog>
                        ) : null}
    </>
  );
}

export function LegacyRefundDialog({ o, action }: any) {
  return (
                      <FormDialog
                        trigger="Refund"
                        triggerVariant="ghost"
                        title={`Refund ${o.customer.name || o.customer.email || "this order"}`}
                        description={`Money goes back through ${PAYMENT_PROVIDERS[o.provider as "razorpay"] ?? o.provider} to how they paid, usually in 5–7 working days. This can't be undone.`}
                        action={action}
                        submitLabel="Refund"
                        submitVariant="danger"
                      >
                        <Field
                          label="Amount"
                          name="amount"
                          type="number"
                          min={0.01}
                          max={(o.amount - o.refundedAmount) / 100}
                          step="0.01"
                          placeholder={String((o.amount - o.refundedAmount) / 100)}
                          hint={`empty = all ${formatMoney(o.amount - o.refundedAmount, o.currency)}`}
                        />
                        <Field label="Reason" name="reason" maxLength={500} hint="optional, saved on the contact" />
                        {/* Since then, on purpose: ticked by default (full refunds remove the access unless unticked). */}
                        <Checkbox name="revokeAccess" defaultChecked label="Also remove the course and community access this order gave (full refunds only)" />
                      </FormDialog>
  );
}
