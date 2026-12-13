"use client";

import { CalendarPlus, Plus, ShoppingCart } from "lucide-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { CalendarDrawer } from "./calendar-drawer";
import { usePageEmbeds } from "./embeds-context";
import { FormDrawer } from "./form-drawer";
import { OrderFormDrawer } from "./order-form-drawer";

/**
 * The "Create new …" button under a Form, Calendar or Order form element's picker (docs/FUNNELS.md "Create in place"):
 * opens its drawer, which makes the record and puts it in this section. Nothing outside the page builder.
 */
export function CreateInPlace({ kind, sectionId, productId }: { kind: "form" | "calendar" | "order"; sectionId: string; productId?: string | null }) {
  const embeds = usePageEmbeds();
  const [open, setOpen] = useState(false);
  if (!embeds) return null;
  const label = kind === "form" ? "Create new form" : kind === "calendar" ? "Create new calendar" : productId ? "Change product, bump or upsell" : "Create new product";
  const Icon = kind === "calendar" ? CalendarPlus : kind === "order" ? ShoppingCart : Plus;
  return (
    <>
      <Button size="sm" variant="secondary" className="mt-2" onClick={() => setOpen(true)} data-create-in-place={kind}>
        <Icon /> {label}
      </Button>
      {kind === "form" ? <FormDrawer open={open} onOpenChange={setOpen} embed={{ mode: "inline", sectionId }} /> : null}
      {kind === "calendar" ? <CalendarDrawer open={open} onOpenChange={setOpen} sectionId={sectionId} /> : null}
      {kind === "order" ? <OrderFormDrawer open={open} onOpenChange={setOpen} sectionId={sectionId} productId={productId} /> : null}
    </>
  );
}
