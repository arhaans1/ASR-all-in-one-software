import { products, type UserTx } from "@asr/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { priceLabel } from "./payments";

/**
 * Payment options at checkout (docs/PAYMENTS.md "Payment options", GHL's price options): a product's checkout also offers
 * other products of the account as choices, e.g. "Pay in full ₹9,999" (this product) or "3 monthly payments of ₹3,499"
 * (an instalment plan). Each choice is a product of its own, so its checkout prices, charges, invoices and grants access
 * exactly as it does alone; the choice only switches which checkout the buyer is on.
 */

export const MAX_PAYMENT_OPTIONS = 3;
/** A choice's button text, e.g. "Pay in full"; left empty, the checkout shows the product's name. */
const label = z.string().trim().max(40, "Keep labels to 40 characters").default("");

export const paymentOptionsInput = z.object({
  /** This product's own choice label (it is always the first choice). */
  label,
  options: z.array(z.object({ productId: z.uuid("Pick a product"), label })).max(MAX_PAYMENT_OPTIONS, `At most ${MAX_PAYMENT_OPTIONS} other choices`),
});
export type PaymentOptions = z.infer<typeof paymentOptionsInput>;

/** Saves a product's payment options (people who manage payments, like products). No options (or null) removes them. */
export async function setPaymentOptions(tx: UserTx, subAccountId: string, productId: string, raw: z.input<typeof paymentOptionsInput> | null) {
  const input = raw ? paymentOptionsInput.parse(raw) : null;
  const value = input && input.options.length ? input : null;
  const [main] = await tx.select({ id: products.id, currency: products.currency }).from(products).where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId)));
  if (!main) throw new UserFacingError("That product isn't there any more.");
  if (value) {
    const ids = value.options.map((o) => o.productId);
    if (ids.includes(productId)) throw new UserFacingError("This product is already the first choice; pick other products.");
    if (new Set(ids).size !== ids.length) throw new UserFacingError("Each product can be a choice only once.");
    const found = await tx
      .select({ id: products.id, name: products.name, currency: products.currency, status: products.status })
      .from(products)
      .where(and(eq(products.subAccountId, subAccountId), inArray(products.id, ids)));
    for (const id of ids) {
      const p = found.find((f) => f.id === id);
      if (!p) throw new UserFacingError("A chosen product isn't in this client account.");
      if (p.currency !== main.currency) throw new UserFacingError(`"${p.name}" is in ${p.currency}; choices must use the same currency.`);
      if (p.status !== "active") throw new UserFacingError(`"${p.name}" is archived; restore it first.`);
    }
  }
  let rows: { id: string }[];
  try {
    rows = await tx
      .update(products)
      .set({ paymentOptions: value })
      .where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId)))
      .returning({ id: products.id });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
    throw error;
  }
  if (!rows.length) throw new UserFacingError("You need permission to manage payments to change products (one that sells a client plan needs an admin).");
  return value;
}

export type CheckoutChoice = { productId: string; label: string; price: string; current: boolean };

type ChoiceRow = {
  product_id: string;
  label: string;
  name: string;
  amount: number;
  currency: string;
  billing: string;
  billing_interval: string | null;
  billing_interval_count: number | null;
  instalment_count: number | null;
  trial_days: number | null;
  is_current: boolean;
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The choices to show on the checkout of `currentId` (withService): those of `mainId` (the product whose checkout link was
 * shared, or the page itself), when the page is one of them. Empty when there's nothing to choose.
 */
export async function checkoutPaymentOptions(tx: UserTx, mainId: string, currentId: string): Promise<CheckoutChoice[]> {
  if (!uuid.test(mainId) || !uuid.test(currentId)) return [];
  const rows = await tx.execute<ChoiceRow>(sql`select * from app.checkout_payment_options(${mainId}, ${currentId})`);
  return rows.map((r) => ({
    productId: r.product_id,
    label: r.label,
    price:
      (r.billing === "subscription" && r.trial_days ? `${r.trial_days}-day free trial, then ` : "") +
      priceLabel(r.amount, r.currency, { billing: r.billing, interval: r.billing_interval, intervalCount: r.billing_interval_count, instalmentCount: r.instalment_count }),
    current: r.is_current,
  }));
}
