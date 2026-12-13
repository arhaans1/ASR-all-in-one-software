"use client";

import { Loader2 } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "../ui/button";
import { Input, Label, Select, Textarea } from "../ui/form";
import type { ButtonTargets } from "@asr/core";
import { Sheet } from "../ui/overlay";
import { orderFormInPlaceAction } from "./actions";
import { usePageEmbeds } from "./embeds-context";

/**
 * "Order form" inside the page builder (docs/FUNNELS.md "Create in place"): pick a product or create a one-time one
 * (name, price in ₹), with an order bump and the upsell shown after paying. Visitors pay on the page through the
 * account's payment gateway; nothing is charged here. With `popupButtons` it goes in a "Buy now" pop-up those buttons
 * open instead of an order form section.
 */
export function OrderFormDrawer({
  open,
  onOpenChange,
  sectionId,
  productId: current,
  popupButtons,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sectionId?: string;
  productId?: string | null;
  popupButtons?: ButtonTargets;
}) {
  const embeds = usePageEmbeds();
  const products = embeds?.info?.products ?? [];
  const [mode, setMode] = useState<"pick" | "new">(current ? "pick" : "new");
  const [productId, setProductId] = useState(current ?? "");
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [description, setDescription] = useState("");
  const [bumpId, setBumpId] = useState("");
  const [bumpHeadline, setBumpHeadline] = useState("");
  const [upsellId, setUpsellId] = useState("");
  const [busy, start] = useTransition();

  const save = () =>
    start(async () => {
      if (!embeds) return;
      const amount = Number(price);
      if (mode === "new" && (!name.trim() || !(amount >= 1))) return void toast.error("Give the product a name and a price of at least ₹1.");
      if (mode === "pick" && !productId) return void toast.error("Pick a product.");
      if (!(await embeds.saveFirst())) return;
      const res = await orderFormInPlaceAction(embeds.subAccountId, embeds.pageId, {
        ...(mode === "pick" ? { productId } : { product: { name: name.trim(), price: amount, description: description.trim() || null } }),
        ...(bumpId ? { bump: { productId: bumpId, headline: bumpHeadline.trim() || null } } : {}),
        ...(upsellId ? { upsell: { productId: upsellId } } : {}),
        sectionId,
        popupButtons,
      });
      if (!res.ok) return void toast.error(res.error);
      toast.success(
        popupButtons
          ? mode === "new"
            ? "Product created: the button now opens its order form in a pop-up. It's under Payments too."
            : "The button now opens that order form in a pop-up."
          : mode === "new"
            ? "Product created and its order form added. It's under Payments too."
            : "Order form added.",
      );
      onOpenChange(false);
      embeds.reload();
    });

  const others = products.filter((p) => p.id !== productId);
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={popupButtons ? "Buy now pop-up" : "Order form"}
      description={popupButtons ? "The button opens this order form in a pop-up: visitors fill in their details and pay there." : "Visitors fill in their details and pay right on the page."}
    >
      <div className="space-y-5" data-embed-drawer="order">
        <div className="flex gap-4 text-sm text-ink">
          <label className="flex items-center gap-2">
            <input type="radio" name="order-mode" className="accent-brand" checked={mode === "new"} onChange={() => setMode("new")} /> New product
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="order-mode" className="accent-brand" checked={mode === "pick"} onChange={() => setMode("pick")} /> A product I have
          </label>
        </div>
        {mode === "pick" ? (
          <div>
            <Label htmlFor="order-product">Product</Label>
            <Select id="order-product" value={productId} onChange={(e) => setProductId(e.target.value)}>
              <option value="">Choose a product…</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <Label htmlFor="order-name">Product name</Label>
              <Input id="order-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} placeholder="Masterclass ticket" />
            </div>
            <div>
              <Label htmlFor="order-price" hint="one-time payment">Price (₹)</Label>
              <Input id="order-price" type="number" min={1} step="1" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="999" />
            </div>
            <div>
              <Label htmlFor="order-desc" hint="optional">Description</Label>
              <Textarea id="order-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
            </div>
          </div>
        )}
        <div className="space-y-2 rounded-lg border border-line p-3">
          <Label htmlFor="order-bump" hint="optional">Order bump</Label>
          <Select id="order-bump" value={bumpId} onChange={(e) => setBumpId(e.target.value)}>
            <option value="">None</option>
            {others.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          {bumpId ? <Input aria-label="Order bump headline" value={bumpHeadline} onChange={(e) => setBumpHeadline(e.target.value)} placeholder="Yes, add the workbook too!" /> : null}
        </div>
        <div className="space-y-2 rounded-lg border border-line p-3">
          <Label htmlFor="order-upsell" hint="optional, after paying">One-click upsell</Label>
          <Select id="order-upsell" value={upsellId} onChange={(e) => setUpsellId(e.target.value)}>
            <option value="">None</option>
            {others.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <p className="text-xs text-muted">Create the bump and upsell products under Payments first. Prices, GST and the gateway are edited there.</p>
        </div>
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy || !embeds} data-embed-save>
            {busy ? <Loader2 className="animate-spin" /> : null} Save order form
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
