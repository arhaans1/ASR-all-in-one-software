"use client";

import { ChevronDown, Settings2 } from "lucide-react";
import { useState } from "react";
import { FormDialog } from "@/components/form-dialog";
import { buttonClass, Checkbox, Field, Label, SelectField, Textarea } from "@/components/ui";
import { DropdownItem, DropdownMenu } from "@/components/ui/overlay";
import type { ActionState } from "@/lib/actions";
import type { GatewayChoice } from "./billing-fields";
import { GstFields } from "./gst-fields";

/**
 * The Payments page's per-row dialogs (each product's order bump, upsell, access, GST, sales role and plan group; each
 * order's refund). They were written in the page itself, so the server sent every closed dialog's whole form, with
 * every product as an option in every product's order bump and upsell: most of the page's 540 KB. Here the form is
 * part of the page's script, sent once, and each row gets only its own values. The forms are the same.
 */

type Action = (state: ActionState, form: FormData) => Promise<ActionState>;

/** A product as the dialogs need it. `money` is its price, formatted on the server. */
export type ProductChoice = { id: string; name: string; money: string; billing: string; currency: string; provider: string; status: string };

export type ProductRow = ProductChoice & {
  /** The price as a number in the main unit (4999 for ₹4,999), for the edit form. */
  price: number;
  description: string | null;
  tags: string[];
  successMessage: string | null;
  redirectUrl: string | null;
  failedUrl?: string | null;
  sales: number;
  bumpProductId: string | null;
  bumpHeadline: string | null;
  bumpDescription: string | null;
  upsellProductId: string | null;
  upsellHeadline: string | null;
  upsellDescription: string | null;
  downsellProductId: string | null;
  downsellHeadline: string | null;
  downsellDescription: string | null;
  courseId: string | null;
  communityId: string | null;
  gstApplicable: boolean;
  gstInclusive: boolean;
  hsnSac: string | null;
  salesRole: string | null;
  planGroup: string | null;
  stockLimit: number | null;
  showStockLeft: boolean;
  stockSold: number | null;
  quantityMax: number | null;
  paymentOptions: { label: string; options: { productId: string; label: string }[] } | null;
};

/** Products that can be the order bump, upsell or downsell of `p` (`current` stays listed even if archived). */
export function offerChoices(p: ProductChoice, products: ProductChoice[], current: string | null) {
  return products.filter((b) => b.id !== p.id && b.billing === "one_time" && b.currency === p.currency && b.provider === p.provider && (b.status === "active" || b.id === current));
}

/** Products that can be a payment option of `p`: same currency, active (`current` stays listed even if archived). */
export function paymentOptionChoices(p: ProductChoice, products: ProductChoice[], current: string | null) {
  return products.filter((b) => b.id !== p.id && b.currency === p.currency && (b.status === "active" || b.id === current));
}

export function ProductDialogs({
  p,
  products,
  courses,
  communities,
  salesRoles,
  gst,
  details,
  actions,
}: {
  p: ProductRow;
  products: ProductChoice[];
  courses: { id: string; title: string }[];
  communities: { id: string; label: string }[];
  salesRoles: [string, string][];
  gst: { profileHref: string; registered: boolean; rate: number };
  /** "Edit details": every gateway with whether it is connected, and the currencies. */
  details: { gateways: GatewayChoice[]; currencies: readonly string[] };
  actions: { details: Action; bump: Action; offers: Action; access: Action; gst: Action; salesRole: Action; planGroup: Action; stock: Action; options: Action };
}) {
  // One "Settings" menu per row instead of a button for each (the row ran off the screen); each item opens its dialog.
  const [open, setOpen] = useState<string | null>(null);
  const items: [string, string][] = [
    ["details", "Edit details"],
    ...(p.billing === "one_time" ? ([["bump", "Order bump"], ["offers", "Upsell"]] as [string, string][]) : []),
    ...(courses.length || communities.length ? ([["access", "Access"]] as [string, string][]) : []),
    ["gst", "GST"],
    ["salesRole", "Sales role"],
    ["stock", "Stock"],
    ["options", "Payment options"],
    ...(p.billing === "subscription" ? ([["planGroup", "Plan group"]] as [string, string][]) : []),
  ];
  return (
    <>
      <DropdownMenu
        trigger={
          <button type="button" aria-label={`Settings for ${p.name}`} className={buttonClass("ghost", "sm")}>
            <Settings2 /> Settings <ChevronDown className="!size-3.5 text-muted" />
          </button>
        }
      >
        {items.map(([key, label]) => (
          <DropdownItem key={key} onSelect={() => setOpen(key)}>
            {label}
          </DropdownItem>
        ))}
      </DropdownMenu>
      <DetailsDialog p={p} details={details} action={actions.details} open={open === "details"} onOpenChange={(o) => setOpen(o ? "details" : null)} />
      {p.billing === "one_time" ? (
        <FormDialog
          trigger={null}
          open={open === "bump"}
          onOpenChange={(o) => setOpen(o ? "bump" : null)}
          title={`Order bump for ${p.name}`}
          description="A tick-box on the checkout page that adds a second product to the same payment. It must use the same currency and payment provider."
          action={actions.bump}
          submitLabel="Save"
        >
          <SelectField label="Offer" name="bumpProductId" defaultValue={p.bumpProductId ?? ""}>
            <option value="">No order bump</option>
            {offerChoices(p, products, p.bumpProductId).map((b) => <option key={b.id} value={b.id}>{b.name} (+{b.money})</option>)}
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
          trigger={null}
          open={open === "offers"}
          onOpenChange={(o) => setOpen(o ? "offers" : null)}
          title={`Upsell and downsell after ${p.name}`}
          description="Shown after the payment, before the thank-you page. The upsell first; if they say no, the downsell. With Stripe, yes charges the card they just used (one click); with Razorpay, a checkout opens with their details filled in. Both must be one-time products with the same currency and payment provider."
          action={actions.offers}
          submitLabel="Save"
        >
          {(["upsell", "downsell"] as const).map((step) => {
            const current = step === "upsell" ? p.upsellProductId : p.downsellProductId;
            return (
              <div key={step} className="space-y-3 rounded-lg border border-line p-3">
                <SelectField label={step === "upsell" ? "Upsell" : "Downsell (if they say no)"} name={`${step}ProductId`} defaultValue={current ?? ""}>
                  <option value="">{step === "upsell" ? "No upsell" : "No downsell"}</option>
                  {offerChoices(p, products, current).map((b) => <option key={b.id} value={b.id}>{b.name} ({b.money})</option>)}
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
      {courses.length || communities.length ? (
        <FormDialog
          trigger={null}
          open={open === "access"}
          onOpenChange={(o) => setOpen(o ? "access" : null)}
          title={`What ${p.name} gives`}
          description="Buying it gives the course (which brings its group) and/or a community or group. Cancelling, refunds with access removal and subscriptions ending take it away. Changes apply to new buyers; people who already bought keep what they have."
          action={actions.access}
          submitLabel="Save"
        >
          <SelectField label="Course" name="courseId" defaultValue={p.courseId ?? ""}>
            <option value="">No course</option>
            {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </SelectField>
          <SelectField label="Community or group" name="communityId" defaultValue={p.communityId ?? ""}>
            <option value="">None (a course brings its own group)</option>
            {communities.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </SelectField>
        </FormDialog>
      ) : null}
      <FormDialog
        trigger={null}
        open={open === "gst"}
        onOpenChange={(o) => setOpen(o ? "gst" : null)}
        title={`GST for ${p.name}`}
        description="Invoices are issued automatically when a GST product is paid, using the details in Settings."
        action={actions.gst}
        submitLabel="Save"
      >
        <GstFields profileHref={gst.profileHref} registered={gst.registered} rate={gst.rate} defaults={{ gstApplicable: p.gstApplicable, gstInclusive: p.gstInclusive, hsnSac: p.hsnSac }} />
        {p.billing !== "one_time" ? <p className="text-xs text-muted">Changing GST on a subscription applies to new buyers. Existing subscriptions keep charging what they started with.</p> : null}
      </FormDialog>
      <FormDialog
        trigger={null}
        open={open === "salesRole"}
        onOpenChange={(o) => setOpen(o ? "salesRole" : null)}
        title={`Sales role for ${p.name}`}
        description="Used by the Revenue page to split sales into L1 offers, courses, upsells and order bumps. Leave it on automatic to work it out from your funnels and order bumps."
        action={actions.salesRole}
        submitLabel="Save"
      >
        <SelectField label="Role" name="salesRole" defaultValue={p.salesRole ?? ""}>
          <option value="">Automatic</option>
          {salesRoles.map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </SelectField>
      </FormDialog>
      <FormDialog
        trigger={null}
        open={open === "stock"}
        onOpenChange={(o) => setOpen(o ? "stock" : null)}
        title={`Limited stock for ${p.name}`}
        description="Sell a set number, like seats in a cohort. Once they're gone the checkout shows Sold out, the order bump isn't offered and an upsell or downsell is skipped. Refunded orders free their place again."
        action={actions.stock}
        submitLabel="Save"
      >
        <Field label="How many can be sold" name="stockLimit" type="number" min={1} max={1000000} defaultValue={p.stockLimit ?? ""} placeholder="Unlimited" hint="empty: unlimited" />
        {p.stockLimit !== null ? <p className="text-xs text-muted">Sold so far: {p.stockSold ?? 0} of {p.stockLimit}.</p> : null}
        <Checkbox label={'Show "Only N left" on the checkout page'} name="showStockLeft" defaultChecked={p.showStockLeft} />
        {p.billing === "one_time" ? (
          <Field label="Most a buyer can choose per order" name="quantityMax" type="number" min={2} max={100} defaultValue={p.quantityMax ?? ""} placeholder="1" hint="empty: one each. 2 to 100 shows a quantity picker on the checkout" />
        ) : null}
      </FormDialog>
      <FormDialog
        trigger={null}
        open={open === "options"}
        onOpenChange={(o) => setOpen(o ? "options" : null)}
        title={`Payment options for ${p.name}`}
        description="Let buyers pick how to pay on this checkout, e.g. pay in full or in instalments. Each choice is another product of yours (same currency), so it charges, invoices and gives access exactly as it does on its own. Up to 3 more choices."
        action={actions.options}
        submitLabel="Save"
      >
        <Field label={`Label for ${p.name} (${p.money})`} name="label" defaultValue={p.paymentOptions?.label ?? ""} maxLength={40} hint="optional" placeholder="Pay in full" />
        {[1, 2, 3].map((n) => {
          const o = p.paymentOptions?.options[n - 1];
          return (
            <div key={n} className="grid gap-2 sm:grid-cols-2">
              <SelectField label={`Choice ${n + 1}`} name={`option${n}`} defaultValue={o?.productId ?? ""}>
                <option value="">None</option>
                {paymentOptionChoices(p, products, o?.productId ?? null).map((b) => <option key={b.id} value={b.id}>{b.name} ({b.money})</option>)}
              </SelectField>
              <Field label="Label" name={`label${n}`} defaultValue={o?.label ?? ""} maxLength={40} hint="optional" placeholder={n === 1 ? "3 monthly payments" : "Product name"} />
            </div>
          );
        })}
      </FormDialog>
      {p.billing === "subscription" ? (
        <FormDialog
          trigger={null}
          open={open === "planGroup"}
          onOpenChange={(o) => setOpen(o ? "planGroup" : null)}
          title={`Plan group for ${p.name}`}
          description="Subscriptions with the same plan group (same provider and currency) can be switched between: a pricier plan straight away, with the provider charging the difference; a cheaper one from the next renewal."
          action={actions.planGroup}
          submitLabel="Save"
        >
          <Field label="Plan group" name="planGroup" defaultValue={p.planGroup ?? ""} maxLength={60} placeholder="e.g. Membership" hint="empty: none" />
        </FormDialog>
      ) : null}
    </>
  );
}

const RECURRING = ["razorpay", "stripe", "paypal"];
/** Offered before they're connected (connect later); the others only once connected. */
const ALWAYS = ["razorpay", "stripe"];

/** A product's name, description, price, currency, gateway, buyer tags and what happens after paying. */
function DetailsDialog({
  p,
  details,
  action,
  open,
  onOpenChange,
}: {
  p: ProductRow;
  details: { gateways: GatewayChoice[]; currencies: readonly string[] };
  action: Action;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const recurring = p.billing !== "one_time";
  // Razorpay and Stripe always (connect later), the others once connected, and the product's own gateway.
  // Subscriptions and instalments stay on Razorpay, Stripe or PayPal.
  const gateways = details.gateways.filter((g) => (g.connected || ALWAYS.includes(g.key) || g.key === p.provider) && (!recurring || RECURRING.includes(g.key) || g.key === p.provider));
  return (
    <FormDialog
      trigger={null}
      open={open}
      onOpenChange={onOpenChange}
      title={`Edit ${p.name}`}
      description="What buyers see and pay. Billing, access, offers, GST and stock have their own settings."
      action={action}
      submitLabel="Save"
    >
      <Field label="Name" name="name" required maxLength={200} defaultValue={p.name} />
      <div>
        <Label htmlFor={`pd-${p.id}`} hint="optional">Description</Label>
        <Textarea id={`pd-${p.id}`} name="description" defaultValue={p.description ?? ""} maxLength={2000} rows={3} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label={recurring ? "Price (each charge)" : "Price"} name="price" type="number" min={1} step="0.01" required defaultValue={p.price} />
        <SelectField label="Currency" name="currency" defaultValue={p.currency}>
          {details.currencies.map((c) => <option key={c}>{c}</option>)}
        </SelectField>
      </div>
      <SelectField label="Collect with" name="provider" defaultValue={p.provider}>
        {gateways.map((g) => (
          <option key={g.key} value={g.key}>
            {g.label}
            {g.connected ? "" : " (not connected yet)"}
          </option>
        ))}
      </SelectField>
      {gateways.some((g) => g.key === "paypal") ? <p className="-mt-2 text-xs text-muted">PayPal takes USD, EUR, GBP, SGD and AUD only, not INR or AED.</p> : null}
      {p.sales > 0 || recurring ? (
        <p data-edit-price-note className="text-xs text-muted">
          {recurring
            ? "A new price applies to new buyers. Subscriptions and instalments already running keep charging what they started with."
            : "A new price applies to new orders. Past orders keep what they paid."}
        </p>
      ) : null}
      <Field label="Tag buyers" name="tags" defaultValue={p.tags.join(", ")} hint="comma-separated" placeholder="whitening-customer" />
      <Field label="Thank-you message" name="successMessage" defaultValue={p.successMessage ?? ""} maxLength={1000} hint="optional" />
      <Field label="Or send buyers to" name="redirectUrl" defaultValue={p.redirectUrl ?? ""} maxLength={500} hint="optional" placeholder="https://…" />
      <Field label="If the payment fails, send buyers to" name="failedUrl" defaultValue={p.failedUrl ?? ""} maxLength={500} hint="optional: otherwise a page with a Try again button" placeholder="https://…" />
    </FormDialog>
  );
}

/** `left` is what can still be refunded, in paise; `leftMoney` the same, formatted on the server. */
export function RefundDialog({ who, provider, left, leftMoney, action }: { who: string; provider: string; left: number; leftMoney: string; action: Action }) {
  return (
    <FormDialog
      trigger="Refund"
      triggerVariant="ghost"
      title={`Refund ${who}`}
      description={`Money goes back through ${provider} to how they paid, usually in 5–7 working days. This can't be undone.`}
      action={action}
      submitLabel="Refund"
      submitVariant="danger"
    >
      <Field label="Amount" name="amount" type="number" min={0.01} max={left / 100} step="0.01" placeholder={String(left / 100)} hint={`empty = all ${leftMoney}`} />
      <Field label="Reason" name="reason" maxLength={500} hint="optional, saved on the contact" />
      <Checkbox name="revokeAccess" defaultChecked label="Also remove the course and community access this order gave (full refunds only)" />
    </FormDialog>
  );
}
