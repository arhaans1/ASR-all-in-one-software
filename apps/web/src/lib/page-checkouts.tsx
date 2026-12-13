import "server-only";
import { accountPhoneCountry, getPublicProduct, popupProductIds, type PageContent } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import type { ReactNode } from "react";
import { CheckoutPanel } from "@/components/checkout-card";

/** Most products the page editor renders up front so switching an Order form's product shows it straight away. */
const EDITOR_PRODUCTS_MAX = 30;

/**
 * The "Order form" sections' and "Buy now" pop-ups' checkouts (docs/FUNNELS.md "Order form section"), rendered on the
 * server and handed to the page renderer: only the page's own client account's active products. `extraIds` adds the editor's other products.
 */
export async function loadPageCheckouts(subAccountId: string, content: PageContent, extraIds: string[] = []): Promise<Record<string, ReactNode>> {
  const used = [...content.sections.flatMap((s) => (s.type === "checkout" && s.productId ? [s.productId] : [])), ...popupProductIds(content)];
  const ids = [...new Set([...used, ...extraIds.slice(0, EDITOR_PRODUCTS_MAX)])].filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (!ids.length) return {};
  const [products, phoneCountry] = await Promise.all([
    withService(getDatabase(), (tx) => Promise.all(ids.map((id) => getPublicProduct(tx, id).catch(() => null)))),
    accountPhoneCountry((fn) => withService(getDatabase(), fn), subAccountId),
  ]);
  return Object.fromEntries(products.flatMap((p) => (p && p.subAccountId === subAccountId && p.status === "active" ? [[p.id, <CheckoutPanel key={p.id} p={p} embedded phoneCountry={phoneCountry} />]] : [])));
}
