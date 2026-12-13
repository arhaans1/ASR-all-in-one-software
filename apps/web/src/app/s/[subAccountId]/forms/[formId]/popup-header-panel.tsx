"use client";

import { DEFAULT_POPUP_KICKER, formatPopupPrice, type PopupHeader } from "@asr/core/popup-header";
import { useId } from "react";
import { LibraryPicker } from "@/components/library-picker";
import { Card, CardBody, CardHeader, Input, Label } from "@/components/ui";

/**
 * The header above the form when it opens in a pop-up (docs/FORMS.md "Pop-up header"): the program's title, its
 * bundle image, a short line and the offer. Pages and buttons (data-asr-popup-* attributes) can override each field.
 */
export function PopupHeaderPanel({ header, onChange }: { header: PopupHeader; onChange: (next: PopupHeader) => void }) {
  const id = useId();
  const set = (key: keyof PopupHeader, value: string) => {
    const next = { ...header } as Record<string, string | undefined>;
    if (value === "" && key !== "kicker") delete next[key];
    else next[key] = value;
    onChange(next as PopupHeader);
  };
  const price = formatPopupPrice(header.price);
  return (
    <Card>
      <CardHeader
        title="Pop-up header"
        description="Shown above the form when a button opens it in a pop-up: title, image, a short line, then the offer. Leave it empty for just the form."
      />
      <CardBody className="space-y-3">
        <div>
          <Label htmlFor={`${id}-title`} hint="the program's name">Title</Label>
          <Input id={`${id}-title`} value={header.title ?? ""} maxLength={120} onChange={(e) => set("title", e.target.value)} />
        </div>
        <div>
          <Label htmlFor={`${id}-image`} hint="https link; a transparent PNG of the bundle or collage">Image</Label>
          <div className="flex items-center gap-2">
            <Input id={`${id}-image`} type="url" className="min-w-0 flex-1" placeholder="https://…" value={header.image ?? ""} onChange={(e) => set("image", e.target.value.trim())} />
            <LibraryPicker kind="image" onPick={(f) => set("image", f.url)} />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor={`${id}-kicker`} hint="clear it to hide the line">Line above the offer</Label>
            <Input id={`${id}-kicker`} value={header.kicker ?? DEFAULT_POPUP_KICKER} maxLength={120} onChange={(e) => set("kicker", e.target.value)} />
          </div>
          <div>
            <Label htmlFor={`${id}-price`} hint="1999 shows as ₹1,999">Price</Label>
            <Input id={`${id}-price`} value={header.price ?? ""} maxLength={40} onChange={(e) => set("price", e.target.value)} />
          </div>
        </div>
        <div>
          <Label htmlFor={`${id}-offer`} hint="optional">Offer line</Label>
          <Input
            id={`${id}-offer`}
            value={header.offer ?? ""}
            maxLength={160}
            placeholder={price ? (header.title ? `Get ${header.title} for ${price}` : `Get it for ${price}`) : "Get <title> for ₹<price>"}
            onChange={(e) => set("offer", e.target.value)}
          />
        </div>
      </CardBody>
    </Card>
  );
}
