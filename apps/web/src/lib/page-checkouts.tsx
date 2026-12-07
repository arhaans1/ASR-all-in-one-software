import "server-only";
import { getPublicProduct, priceLabel, type PageContent } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { cache, type ReactNode } from "react";
import { CheckoutPanel } from "@/components/checkout-card";
import type { CatalogProduct } from "@/components/page/page-renderer";

/** Most products the page editor loads up front so picking another product shows it straight away. */
const EDITOR_PRODUCTS_MAX = 30;

const isId = (id: string) => /^[0-9a-f-]{36}$/i.test(id);

/** Product ids used by the page's Order form sections and by its Product catalog sections. */
function usedProductIds(content: PageContent) {
  const checkout = content.sections.flatMap((s) => (s.type === "checkout" && s.productId ? [s.productId] : []));
  const catalog = content.sections.flatMap((s) => (s.type === "products" ? s.items.flatMap((it) => (it.productId ? [it.productId] : [])) : []));
  return { checkout, catalog };
}

/** Every product the page (and the editor's picker) needs, read once per request in one transaction. */
const productsByKey = cache(async (key: string) => {
  const ids = key.split(",");
  return withService(getDatabase(), (tx) => Promise.all(ids.map((id) => getPublicProduct(tx, id).catch(() => null))));
});

async function loadProducts(content: PageContent, extraIds: string[]) {
  const { checkout, catalog } = usedProductIds(content);
  const ids = [...new Set([...checkout, ...catalog, ...extraIds.slice(0, EDITOR_PRODUCTS_MAX)])].filter(isId).sort();
  return ids.length ? (await productsByKey(ids.join(","))).filter((p) => p !== null) : [];
}

/**
 * The "Order form" sections' checkouts (docs/FUNNELS.md "Order form section"), rendered on the server and handed to the
 * page renderer: only the page's own client account's active products. `extraIds` adds the editor's other products.
 */
export async function loadPageCheckouts(subAccountId: string, content: PageContent, extraIds: string[] = []): Promise<Record<string, ReactNode>> {
  const { checkout } = usedProductIds(content);
  if (!checkout.length && !extraIds.length) return {};
  const wanted = new Set([...checkout, ...extraIds.slice(0, EDITOR_PRODUCTS_MAX)]);
  const products = await loadProducts(content, extraIds);
  return Object.fromEntries(products.flatMap((p) => (wanted.has(p.id) && p.subAccountId === subAccountId && p.status === "active" ? [[p.id, <CheckoutPanel key={p.id} p={p} embedded />]] : [])));
}

/**
 * The "Product catalog" sections' products (docs/FUNNELS.md "Product catalog section"): name, short description, price
 * and whether it's sold out, only for the page's own client account's products that can be sold. `extraIds` adds the
 * editor's other products so picking one shows it straight away.
 */
export async function loadPageProducts(subAccountId: string, content: PageContent, extraIds: string[] = []): Promise<Record<string, CatalogProduct>> {
  const { catalog } = usedProductIds(content);
  if (!catalog.length && !extraIds.length) return {};
  const wanted = new Set([...catalog, ...extraIds.slice(0, EDITOR_PRODUCTS_MAX)]);
  const products = await loadProducts(content, extraIds);
  return Object.fromEntries(
    products.flatMap((p) =>
      wanted.has(p.id) && p.subAccountId === subAccountId && p.ready
        ? [[p.id, { id: p.id, name: p.name, description: p.description ? p.description.slice(0, 280) : null, price: priceLabel(p.amount, p.currency, p.billing), soldOut: !!p.stock?.soldOut }]]
        : [],
    ),
  );
}
