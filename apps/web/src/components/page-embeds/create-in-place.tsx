"use client";

import { CalendarPlus, ExternalLink, Plus, ShoppingCart } from "lucide-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { CalendarDrawer } from "./calendar-drawer";
import { usePageEmbeds } from "./embeds-context";
import { FormDrawer } from "./form-drawer";
import { OrderFormDrawer } from "./order-form-drawer";

/**
 * The "Create new …" button under a Form, Calendar or Order form element's picker (docs/FUNNELS.md "Create in place"):
 * opens its drawer, which makes the record and puts it in this section. With one chosen (`currentId`, or the order
 * form's `productId`), a link opens it in a new tab: the form or calendar to edit, the product's checkout to look at.
 * Nothing outside the page builder.
 */
export function CreateInPlace({ kind, sectionId, productId, currentId }: { kind: "form" | "calendar" | "order"; sectionId: string; productId?: string | null; currentId?: string | null }) {
  const embeds = usePageEmbeds();
  const [open, setOpen] = useState(false);
  if (!embeds) return null;
  const label = kind === "form" ? "Create new form" : kind === "calendar" ? "Create new calendar" : productId ? "Change product, bump or upsell" : "Create new product";
  const Icon = kind === "calendar" ? CalendarPlus : kind === "order" ? ShoppingCart : Plus;
  const chosen = kind === "order" ? productId : currentId;
  const open_ = chosen
    ? kind === "form"
      ? { href: `/s/${embeds.subAccountId}/forms/${chosen}`, label: "Edit form" }
      : kind === "calendar"
        ? { href: `/s/${embeds.subAccountId}/calendars/${chosen}`, label: "Edit calendar" }
        : { href: `/pay/${chosen}`, label: "See checkout" }
    : null;
  return (
    <>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <Button size="sm" variant="secondary" onClick={() => setOpen(true)} data-create-in-place={kind}>
          <Icon /> {label}
        </Button>
        {open_ ? (
          <a className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline" href={open_.href} target="_blank" rel="noreferrer" data-open-embed={kind}>
            <ExternalLink className="size-3" /> {open_.label}
          </a>
        ) : null}
      </div>
      {kind === "form" ? <FormDrawer open={open} onOpenChange={setOpen} embed={{ mode: "inline", sectionId }} /> : null}
      {kind === "calendar" ? <CalendarDrawer open={open} onOpenChange={setOpen} sectionId={sectionId} /> : null}
      {kind === "order" ? <OrderFormDrawer open={open} onOpenChange={setOpen} sectionId={sectionId} productId={productId} /> : null}
    </>
  );
}
