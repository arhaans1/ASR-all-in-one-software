"use client";

import type { EmailBlock } from "@asr/core/email-design";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { emailProductsAction, type EmailProduct } from "@/app/email-actions";
import { Input, Label, Select, Textarea } from "@/components/ui";
import { EmailImageField } from "./email-image-field";

type ProductBlock = Extract<EmailBlock, { type: "product" }>;

/** The Product block's settings: pick one of the account's products (fills the card) or type the details. */
export function ProductFields({ b, set }: { b: ProductBlock; set: (p: Partial<ProductBlock>) => void }) {
  const { subAccountId } = useParams<{ subAccountId?: string }>();
  const [products, setProducts] = useState<EmailProduct[] | null>(null);

  useEffect(() => {
    if (!subAccountId) return setProducts([]);
    let live = true;
    emailProductsAction(subAccountId).then((res) => live && setProducts(res.ok ? res.data : []));
    return () => {
      live = false;
    };
  }, [subAccountId]);

  function pick(id: string) {
    const p = products?.find((x) => x.id === id);
    if (p) set({ productId: p.id, name: p.name, price: p.price, description: p.description.slice(0, 1000), url: p.url });
  }

  return (
    <>
      <div>
        <Label hint="fills the name, price, description and link">Product</Label>
        <Select value={products?.some((p) => p.id === b.productId) ? b.productId : ""} onChange={(e) => pick(e.target.value)} aria-label="Pick a product" disabled={!products?.length}>
          <option value="">{products === null ? "Loading products…" : products.length ? "Pick a product…" : "No products to pick: type the details below"}</option>
          {products?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {p.price}
            </option>
          ))}
        </Select>
      </div>
      <div>
        <Label hint="optional">Picture</Label>
        <EmailImageField value={b.src} onChange={(src) => set({ src })} />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div><Label>Name</Label><Input value={b.name} maxLength={200} onChange={(e) => set({ name: e.target.value })} aria-label="Product name" /></div>
        <div><Label>Price</Label><Input value={b.price} maxLength={80} onChange={(e) => set({ price: e.target.value })} aria-label="Product price" placeholder="₹1,999" /></div>
      </div>
      <Textarea rows={3} value={b.description} maxLength={1000} onChange={(e) => set({ description: e.target.value })} aria-label="Product description" placeholder="A line or two about it (optional)" />
      <div className="grid grid-cols-2 gap-3">
        <div><Label>Button label</Label><Input value={b.buttonLabel} maxLength={80} onChange={(e) => set({ buttonLabel: e.target.value })} aria-label="Product button label" /></div>
        <div><Label>Button link</Label><Input value={b.url} onChange={(e) => set({ url: e.target.value })} aria-label="Product link" placeholder="https://… (its checkout link)" /></div>
      </div>
      <p className="text-xs text-muted">The card keeps these details: if the product&apos;s price changes later, pick it again.</p>
    </>
  );
}
