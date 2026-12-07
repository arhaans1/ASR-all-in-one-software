import { products, type ShippingAddress, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * Shipping address at checkout (docs/PAYMENTS.md "Shipping address"): a product can ask buyers for one (physical
 * products, GHL's order form address). It is kept on the order or subscription; upsells and downsells that ask for one
 * take the address of the order they follow (a database trigger).
 */

const line = (max: number, required?: string) => (required ? z.string().trim().min(1, required).max(max) : z.string().trim().max(max));

export const shippingAddressInput = z
  .object({
    line1: line(200, "Enter your address"),
    line2: line(200).default(""),
    city: line(100, "Enter your city"),
    state: line(100, "Enter your state"),
    postalCode: line(20, "Enter your PIN or postal code"),
    country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Pick a country").default("IN"),
  })
  .superRefine((a, ctx) => {
    if (a.country === "IN" && !/^\d{6}$/.test(a.postalCode)) ctx.addIssue({ code: "custom", path: ["postalCode"], message: "Enter a 6-digit PIN code" });
  })
  .transform((a): ShippingAddress => ({ line1: a.line1, ...(a.line2 ? { line2: a.line2 } : {}), city: a.city, state: a.state, postalCode: a.postalCode, country: a.country }));

/** One line for lists, emails and exports: "12 MG Road, Indiranagar, Bengaluru, Karnataka 560038, IN". */
export function formatAddress(a: ShippingAddress | null | undefined) {
  if (!a) return "";
  return [a.line1, a.line2, a.city, `${a.state} ${a.postalCode}`.trim(), a.country].filter(Boolean).join(", ");
}

/** Whether the product's checkout asks for a shipping address (withService). */
export async function productCollectsAddress(tx: UserTx, productId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(productId)) return false;
  const [r] = await tx.execute<{ on: boolean }>(sql`select app.product_collects_address(${productId}) as on`);
  return !!r?.on;
}

/** Checks the address a checkout needs: null when the product doesn't ask for one, an error when it's missing. */
export function checkoutAddress(collects: boolean, raw: unknown): ShippingAddress | null {
  if (!collects) return null;
  if (!raw || typeof raw !== "object") throw new UserFacingError("Enter your shipping address.");
  return shippingAddressInput.parse(raw);
}

/** Saves it on the checkout just started (withService). */
export async function saveCheckoutAddress(tx: UserTx, kind: "order" | "subscription", id: string, address: ShippingAddress | null) {
  if (!address) return;
  await tx.execute(sql`select app.save_checkout_address(${kind}, ${id}, ${JSON.stringify(address)}::jsonb)`);
}

/** Turns the shipping address question on or off for a product (admins: products are changed by admins only). */
export async function setCollectAddress(tx: UserTx, subAccountId: string, productId: string, on: boolean) {
  let rows: { id: string }[];
  try {
    rows = await tx
      .update(products)
      .set({ collectAddress: on })
      .where(and(eq(products.subAccountId, subAccountId), eq(products.id, productId)))
      .returning({ id: products.id });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change products.");
    throw error;
  }
  if (!rows.length) throw new UserFacingError("That product isn't there any more, or only admins can change it.");
}
