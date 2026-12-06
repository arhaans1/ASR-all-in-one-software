import { z } from "zod";

/**
 * The header above a form in a pop-up (docs/FORMS.md "Pop-up header"): the program's title, its bundle or
 * collage image, a short line ("Take your next step") and the offer ("Get <title> for ₹<price>"), then the form.
 * Set on the form (defaults), on a page's popup, or on the button (forms.js data-asr-popup-* attributes);
 * the button wins, then the page, then the form. Browser-safe: forms.js and the page renderer use the same rules.
 */

export const DEFAULT_POPUP_KICKER = "Take your next step";

/** Only https images (a page served over http may also use its own http images, checked in forms.js). */
export function cleanPopupImage(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim();
  if (!v || v.length > 1000) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !/["'<>\s\\]/.test(v) ? u.href : null;
  } catch {
    return null;
  }
}

const text = (max: number) =>
  z
    .string()
    .transform((s) => s.replace(/\s+/g, " ").trim())
    .pipe(z.string().max(max, `Keep it under ${max} characters`));

/** What can be given (MCP, the builder): each field optional; an empty kicker hides the line. */
export const POPUP_HEADER_FIELDS = {
  title: text(120),
  image: z.string().refine((v) => v.trim() === "" || cleanPopupImage(v) !== null, "Use an https:// image link"),
  kicker: text(120),
  price: text(40),
  offer: text(160),
};
export const popupHeaderInputSchema = z.object(POPUP_HEADER_FIELDS).partial().strict();
export type PopupHeaderInput = z.infer<typeof popupHeaderInputSchema>;

/** As stored on a form (settings.popup): a bad value is dropped instead of breaking the form. */
export const popupHeaderSchema = z.object({
  title: text(120).optional().catch(undefined),
  image: z.preprocess((v) => cleanPopupImage(v) ?? undefined, z.string().optional()),
  kicker: text(120).optional().catch(undefined),
  price: text(40).optional().catch(undefined),
  offer: text(160).optional().catch(undefined),
});
export type PopupHeader = z.infer<typeof popupHeaderSchema>;

/** Applies changes; null (or "") clears a field, except kicker where "" means "no line". */
export function mergePopupHeader(current: PopupHeader | undefined, changes: Record<string, unknown>): PopupHeader {
  const next: Record<string, unknown> = { ...(current ?? {}) };
  for (const key of Object.keys(POPUP_HEADER_FIELDS)) {
    if (!(key in changes)) continue;
    const v = changes[key];
    if (v === null || v === undefined || (v === "" && key !== "kicker")) delete next[key];
    else next[key] = v;
  }
  return popupHeaderSchema.parse(next);
}

/** "1999" → "₹1,999"; "₹1,999", "$49" or "Rs. 999 only" stay as written. */
export function formatPopupPrice(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if (/^\d[\d,]*(\.\d{1,2})?$/.test(v)) {
    const n = Number(v.replace(/,/g, ""));
    if (Number.isFinite(n)) return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  }
  return v;
}

export type PopupHeaderLines = { title: string | null; image: string | null; kicker: string | null; offer: string | null };

/** Field by field, the first layer that sets it wins (button, then page, then form). */
export function layerPopupHeader(...layers: (Partial<Record<keyof PopupHeader, string | null | undefined>> | null | undefined)[]): PopupHeader {
  const out: Record<string, string> = {};
  for (const key of Object.keys(POPUP_HEADER_FIELDS)) {
    for (const l of layers) {
      const v = l?.[key as keyof PopupHeader];
      if (typeof v === "string" && (v !== "" || key === "kicker")) {
        out[key] = v;
        break;
      }
    }
  }
  return popupHeaderSchema.parse(out);
}

/** What the pop-up shows, in order. Null when there's no header at all (the pop-up shows just the form). */
export function popupHeaderLines(h: PopupHeader | null | undefined): PopupHeaderLines | null {
  if (!h) return null;
  const title = h.title || null;
  const image = h.image ? cleanPopupImage(h.image) : null;
  const price = formatPopupPrice(h.price);
  const offer = h.offer || (price ? (title ? `Get ${title} for ${price}` : `Get it for ${price}`) : null);
  if (!title && !image && !offer && !h.kicker) return null;
  const kicker = h.kicker === undefined ? (image || offer ? DEFAULT_POPUP_KICKER : null) : h.kicker || null;
  return { title, image, kicker, offer };
}
