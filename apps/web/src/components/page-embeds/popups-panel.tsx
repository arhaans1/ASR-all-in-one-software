"use client";

import { MAIN_POPUP_ID, newPopupId, popupHref } from "@asr/core/page-popup-links";
import {
  POPUP_FREQUENCIES,
  POPUP_FREQUENCY_LABELS,
  POPUP_POSITION_LABELS,
  POPUP_POSITIONS,
  POPUP_SIZE_LABELS,
  POPUP_SIZES,
  POPUP_TRIGGER_LABELS,
  POPUP_TRIGGERS,
  type PagePopupEntry,
} from "@asr/core/page-popups";
import { BarChart3, ChevronDown, Copy, ExternalLink, Eye, Loader2, MessageSquare, Plus, Trash2 } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { MediaPicker } from "../media-picker";
import { previewPagePopup } from "../page/page-popups";
import { Button } from "../ui/button";
import { Input, Label, Select, Textarea } from "../ui/form";
import type { PagePopupNumbers, PopupFormNumbers } from "@asr/core";
import { formPopupAction, popupNumbersAction } from "./actions";
import { usePageEmbeds } from "./embeds-context";
import { FormDrawer } from "./form-drawer";

/**
 * Every pop-up on the page (docs/FUNNELS.md "Pop-ups"): its form, booking calendar, order form or message, header, when
 * it opens by itself and how often, size and position, and the link that opens it. Changes go into the editor's copy (`onChange`) and are saved
 * with the page; "Create new form" and "Use a form I have" go through the server and reload the page. Form pop-ups
 * show their form's last 30 days (people who saw it, submissions) and link to the form and its analytics. Preview
 * shows a pop-up over the page in the editor as it stands, with sending off.
 */
export function PopupsPanel({ popups, onChange, usedHrefs }: { popups: PagePopupEntry[]; onChange: (list: PagePopupEntry[]) => void; usedHrefs: Set<string> }) {
  const embeds = usePageEmbeds();
  const forms = embeds?.info?.forms ?? [];
  const calendars = embeds?.info?.calendars ?? [];
  const products = embeds?.info?.products ?? [];
  // The account's forms, calendars and products have loaded (until then nothing is flagged as missing).
  const loaded = Boolean(embeds?.info);
  const [openId, setOpenId] = useState<string | null>(popups.length === 1 ? popups[0]!.id : null);
  const [creating, setCreating] = useState(false);
  const [busy, start] = useTransition();
  const set = (id: string, patch: Partial<PagePopupEntry>) => onChange(popups.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  const formIdsKey = [...new Set(popups.map((p) => p.formId).filter((id): id is string => Boolean(id)))].sort().join(",");
  const [numbers, setNumbers] = useState<{ popups: Record<string, PagePopupNumbers>; forms: Record<string, PopupFormNumbers> }>({ popups: {}, forms: {} });
  const subAccountId = embeds?.subAccountId;
  const pageId = embeds?.pageId;
  const hasPopups = popups.length > 0;
  useEffect(() => {
    if (!subAccountId || !pageId || !hasPopups) return;
    let live = true;
    void popupNumbersAction(subAccountId, pageId, formIdsKey ? formIdsKey.split(",") : []).then((r) => {
      if (live && r.ok) setNumbers(r.data);
    });
    return () => {
      live = false;
    };
  }, [subAccountId, pageId, hasPopups, formIdsKey]);

  const addExisting = (formId: string) =>
    start(async () => {
      if (!embeds || !(await embeds.saveFirst())) return;
      const res = await formPopupAction(embeds.subAccountId, embeds.pageId, { formId, popup: { name: forms.find((f) => f.id === formId)?.name.slice(0, 80) ?? "Pop-up" } });
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Pop-up added. Buttons linking to ${res.data.popupHref} open it.`);
      embeds.reload();
    });
  const addMessage = () => {
    const id = newPopupId();
    onChange([...popups, { id, name: "Message", formId: null, message: { heading: "Before you go…", body: "Write your message here.", ctaLabel: null, ctaHref: null, imageUrl: null }, trigger: "exit", frequency: "visit", size: "md", position: "center" }]);
    setOpenId(id);
  };
  // "Book a call": a pop-up with one of the account's booking calendars (wide, opened from buttons).
  const addCalendar = (calendarId: string) => {
    const id = newPopupId();
    const name = calendars.find((c) => c.id === calendarId)?.name.slice(0, 80) ?? "Book a call";
    onChange([...popups, { id, name, formId: null, calendarId, message: null, heading: null, trigger: "click", frequency: "visit", size: "lg", position: "center" }]);
    setOpenId(id);
  };
  // "Buy now": a pop-up with a product's order form (its checkout), opened from buttons.
  const addProduct = (productId: string) => {
    const id = newPopupId();
    const name = products.find((x) => x.id === productId)?.name.slice(0, 80) ?? "Buy now";
    onChange([...popups, { id, name, formId: null, productId, message: null, heading: null, trigger: "click", frequency: "visit", size: "md", position: "center" }]);
    setOpenId(id);
  };
  const kindOf = (p: PagePopupEntry) =>
    p.formId
      ? (forms.find((f) => f.id === p.formId)?.name ?? "Form")
      : p.calendarId
        ? `Calendar: ${calendars.find((c) => c.id === p.calendarId)?.name ?? "booking"}`
        : p.productId
          ? `Order form: ${products.find((x) => x.id === p.productId)?.name ?? "product"}`
          : "Message";

  return (
    <div className="@container space-y-3" data-popups-panel>
      {popups.length === 0 ? <p className="text-sm text-muted">No pop-ups yet. Add one, then set a button&apos;s &ldquo;When clicked&rdquo; to open it.</p> : null}
      {popups.map((p) => {
        const href = popupHref(p.id);
        const open = openId === p.id;
        return (
          <div key={p.id} className="rounded-lg border border-line" data-popup-card={p.id}>
            <button type="button" onClick={() => setOpenId(open ? null : p.id)} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left">
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium text-ink">{p.name}</span>
                <span className="block truncate text-xs text-muted">
                  {kindOf(p)} · {p.trigger === "click" ? "from buttons" : POPUP_TRIGGER_LABELS[p.trigger].toLowerCase()}
                  {usedHrefs.has(href) ? "" : p.trigger === "click" ? " · no button opens it yet" : ""}
                </span>
                {numbers.popups[p.id] || (p.formId && numbers.forms[p.formId]) ? (
                  <span className="block truncate text-xs text-muted" data-popup-numbers>
                    {numbers.popups[p.id] ? popupNumbersLine(p, numbers.popups[p.id]!) : numbersLine(numbers.forms[p.formId!]!)}
                  </span>
                ) : null}
              </span>
              <ChevronDown className={open ? "size-4 rotate-180 text-muted" : "size-4 text-muted"} />
            </button>
            {open ? (
              <div className="space-y-3 border-t border-line p-3">
                <div className="grid gap-3 @md:grid-cols-2">
                  <div>
                    <Label htmlFor={`pp-name-${p.id}`} hint="for your team">Name</Label>
                    <Input id={`pp-name-${p.id}`} value={p.name} maxLength={80} onChange={(e) => set(p.id, { name: e.target.value })} />
                  </div>
                  <div>
                    <Label>Opened by</Label>
                    <div className="flex items-center gap-1">
                      <code className="flex-1 truncate rounded bg-surface-muted px-2 py-1.5 text-xs">{href}</code>
                      <Button size="icon" variant="ghost" aria-label="Copy link" onClick={() => void navigator.clipboard?.writeText(href).then(() => toast.success("Copied"))}>
                        <Copy />
                      </Button>
                    </div>
                  </div>
                </div>
                {p.formId ? (
                  <div>
                    <Label htmlFor={`pp-form-${p.id}`}>Form</Label>
                    <Select id={`pp-form-${p.id}`} value={p.formId} onChange={(e) => e.target.value && set(p.id, { formId: e.target.value })}>
                      {forms.some((f) => f.id === p.formId) ? null : <option value={p.formId}>This form</option>}
                      {forms.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </Select>
                    {embeds ? (
                      <div className="mt-1.5 flex flex-wrap gap-3 text-xs">
                        <a className="inline-flex items-center gap-1 font-medium text-brand hover:underline" href={`/s/${embeds.subAccountId}/forms/${p.formId}`} target="_blank" rel="noreferrer">
                          <ExternalLink className="size-3" /> Edit form
                        </a>
                        <a className="inline-flex items-center gap-1 font-medium text-brand hover:underline" href={`/s/${embeds.subAccountId}/forms/${p.formId}/analytics`} target="_blank" rel="noreferrer">
                          <BarChart3 className="size-3" /> Form analytics
                        </a>
                      </div>
                    ) : null}
                    <WontOpen what="form" missing={loaded && !forms.some((f) => f.id === p.formId)} />
                  </div>
                ) : p.calendarId ? (
                  <div>
                    <Label htmlFor={`pp-cal-${p.id}`}>Booking calendar</Label>
                    <Select id={`pp-cal-${p.id}`} value={p.calendarId} onChange={(e) => e.target.value && set(p.id, { calendarId: e.target.value })}>
                      {calendars.some((c) => c.id === p.calendarId) ? null : <option value={p.calendarId}>This calendar</option>}
                      {calendars.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </Select>
                    {embeds ? (
                      <div className="mt-1.5 flex flex-wrap gap-3 text-xs">
                        <a className="inline-flex items-center gap-1 font-medium text-brand hover:underline" href={`/s/${embeds.subAccountId}/calendars/${p.calendarId}`} target="_blank" rel="noreferrer">
                          <ExternalLink className="size-3" /> Edit calendar
                        </a>
                      </div>
                    ) : null}
                    <WontOpen what="calendar" missing={loaded && !calendars.some((c) => c.id === p.calendarId)} />
                  </div>
                ) : p.productId ? (
                  <div>
                    <Label htmlFor={`pp-product-${p.id}`}>Product</Label>
                    <Select id={`pp-product-${p.id}`} value={p.productId} onChange={(e) => e.target.value && set(p.id, { productId: e.target.value })}>
                      {products.some((x) => x.id === p.productId) ? null : <option value={p.productId}>This product</option>}
                      {products.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                    </Select>
                    {embeds ? (
                      <div className="mt-1.5 flex flex-wrap gap-3 text-xs">
                        <a className="inline-flex items-center gap-1 font-medium text-brand hover:underline" href={`/s/${embeds.subAccountId}/payments`} target="_blank" rel="noreferrer">
                          <ExternalLink className="size-3" /> Edit products in Payments
                        </a>
                      </div>
                    ) : null}
                    <WontOpen what="product" missing={loaded && !products.some((x) => x.id === p.productId)} archived={products.find((x) => x.id === p.productId)?.archived} />
                  </div>
                ) : (
                  <div className="space-y-2">
                    <Input aria-label="Heading" placeholder="Heading" value={p.message?.heading ?? ""} onChange={(e) => set(p.id, { message: { ...p.message, heading: e.target.value || null } })} />
                    <Textarea aria-label="Text" rows={3} placeholder="Text" value={p.message?.body ?? ""} onChange={(e) => set(p.id, { message: { ...p.message, body: e.target.value || null } })} />
                    <div className="grid gap-2 @md:grid-cols-2">
                      <Input aria-label="Button text" placeholder="Button text" value={p.message?.ctaLabel ?? ""} onChange={(e) => set(p.id, { message: { ...p.message, ctaLabel: e.target.value || null } })} />
                      <Input aria-label="Button link" placeholder="Button link" value={p.message?.ctaHref ?? ""} onChange={(e) => set(p.id, { message: { ...p.message, ctaHref: e.target.value || null } })} />
                    </div>
                    <Input aria-label="Image link" placeholder="Image (https link)" value={p.message?.imageUrl ?? ""} onChange={(e) => set(p.id, { message: { ...p.message, imageUrl: e.target.value.trim() || null } })} />
                  </div>
                )}
                {p.formId || p.calendarId || p.productId ? (
                  <div className="grid gap-3 @md:grid-cols-2">
                    <div>
                      <Label htmlFor={`pp-heading-${p.id}`} hint={p.calendarId ? "above the calendar" : p.productId ? "above the order form" : "above the form"}>Heading</Label>
                      <Input id={`pp-heading-${p.id}`} value={p.heading ?? ""} onChange={(e) => set(p.id, { heading: e.target.value || null })} />
                    </div>
                    <div>
                      <Label htmlFor={`pp-sub-${p.id}`}>Text under it</Label>
                      <Input id={`pp-sub-${p.id}`} value={p.subheading ?? ""} onChange={(e) => set(p.id, { subheading: e.target.value || null })} />
                    </div>
                    <div className="@md:col-span-2">
                      <Label htmlFor={`pp-image-${p.id}`} hint="https link, a transparent PNG works best">Image (bundle or collage)</Label>
                      <div className="flex gap-2">
                        <Input id={`pp-image-${p.id}`} type="url" placeholder="https://…" value={p.image ?? ""} onChange={(e) => set(p.id, { image: e.target.value.trim() || null })} />
                        <MediaPicker onPick={(url) => set(p.id, { image: url })} />
                      </div>
                    </div>
                    <div>
                      <Label htmlFor={`pp-kicker-${p.id}`}>Line above the offer</Label>
                      <Input id={`pp-kicker-${p.id}`} placeholder="Take your next step" value={p.kicker ?? ""} onChange={(e) => set(p.id, { kicker: e.target.value || null })} />
                    </div>
                    <div>
                      <Label htmlFor={`pp-price-${p.id}`} hint="e.g. 1999">Price</Label>
                      <Input id={`pp-price-${p.id}`} placeholder="1999" value={p.price ?? ""} onChange={(e) => set(p.id, { price: e.target.value || null })} />
                    </div>
                    <div className="@md:col-span-2">
                      <Label htmlFor={`pp-offer-${p.id}`} hint="instead of “Get <heading> for ₹<price>”">Offer line</Label>
                      <Input id={`pp-offer-${p.id}`} value={p.offer ?? ""} onChange={(e) => set(p.id, { offer: e.target.value || null })} />
                    </div>
                  </div>
                ) : null}
                <div className="grid gap-3 @md:grid-cols-2">
                  <div>
                    <Label htmlFor={`pp-trigger-${p.id}`}>Opens by itself</Label>
                    <Select id={`pp-trigger-${p.id}`} value={p.trigger} onChange={(e) => set(p.id, { trigger: e.target.value as PagePopupEntry["trigger"] })}>
                      {POPUP_TRIGGERS.map((t) => (
                        <option key={t} value={t}>
                          {POPUP_TRIGGER_LABELS[t]}
                        </option>
                      ))}
                    </Select>
                  </div>
                  {p.trigger === "delay" ? (
                    <div>
                      <Label htmlFor={`pp-delay-${p.id}`} hint="1 to 300">Seconds on the page</Label>
                      <Input id={`pp-delay-${p.id}`} type="number" min={1} max={300} value={p.delaySeconds ?? 10} onChange={(e) => set(p.id, { delaySeconds: Math.min(300, Math.max(1, Math.round(Number(e.target.value) || 10))) })} />
                    </div>
                  ) : p.trigger === "scroll" ? (
                    <div>
                      <Label htmlFor={`pp-scroll-${p.id}`} hint="10 to 100">How far down (%)</Label>
                      <Input id={`pp-scroll-${p.id}`} type="number" min={10} max={100} step={5} value={p.scrollPercent ?? 50} onChange={(e) => set(p.id, { scrollPercent: Math.min(100, Math.max(10, Math.round(Number(e.target.value) || 50))) })} />
                    </div>
                  ) : p.trigger !== "click" ? (
                    <div>
                      <Label htmlFor={`pp-freq-${p.id}`}>How often</Label>
                      <Select id={`pp-freq-${p.id}`} value={p.frequency} onChange={(e) => set(p.id, { frequency: e.target.value as PagePopupEntry["frequency"] })}>
                        {POPUP_FREQUENCIES.map((f) => (
                          <option key={f} value={f}>
                            {POPUP_FREQUENCY_LABELS[f]}
                          </option>
                        ))}
                      </Select>
                    </div>
                  ) : null}
                  {p.trigger === "delay" || p.trigger === "scroll" ? (
                    <div>
                      <Label htmlFor={`pp-freq-${p.id}`}>How often</Label>
                      <Select id={`pp-freq-${p.id}`} value={p.frequency} onChange={(e) => set(p.id, { frequency: e.target.value as PagePopupEntry["frequency"] })}>
                        {POPUP_FREQUENCIES.map((f) => (
                          <option key={f} value={f}>
                            {POPUP_FREQUENCY_LABELS[f]}
                          </option>
                        ))}
                      </Select>
                    </div>
                  ) : null}
                </div>
                {p.id === MAIN_POPUP_ID ? null : (
                  <div className="grid gap-3 @md:grid-cols-2">
                    <div>
                      <Label htmlFor={`pp-size-${p.id}`}>Size</Label>
                      <Select id={`pp-size-${p.id}`} value={p.size} onChange={(e) => set(p.id, { size: e.target.value as PagePopupEntry["size"] })}>
                        {POPUP_SIZES.map((s) => (
                          <option key={s} value={s}>
                            {POPUP_SIZE_LABELS[s]}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div>
                      <Label htmlFor={`pp-pos-${p.id}`} hint="computers">Position</Label>
                      <Select id={`pp-pos-${p.id}`} value={p.position} onChange={(e) => set(p.id, { position: e.target.value as PagePopupEntry["position"] })}>
                        {POPUP_POSITIONS.map((s) => (
                          <option key={s} value={s}>
                            {POPUP_POSITION_LABELS[s]}
                          </option>
                        ))}
                      </Select>
                    </div>
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      if (previewPagePopup(p)) return;
                      toast.error(p.formId ? "Save the page first, then preview this form." : p.calendarId ? "Save the page first, then preview this calendar." : p.productId ? "Save the page first, then preview this order form." : "Add a heading or text first.");
                    }}
                  >
                    <Eye /> Preview
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => onChange(popups.filter((x) => x.id !== p.id))}>
                    <Trash2 /> Remove pop-up
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
      {embeds && popups.length < 10 ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <Button size="sm" onClick={() => setCreating(true)} disabled={busy} data-new-popup-form>
            <Plus /> New pop-up form
          </Button>
          <Button size="sm" variant="secondary" onClick={addMessage} disabled={busy}>
            <MessageSquare /> Message pop-up
          </Button>
          {forms.length ? (
            <Select aria-label="Pop-up with a form I have" className="w-auto flex-1" value="" disabled={busy} onChange={(e) => e.target.value && addExisting(e.target.value)}>
              <option value="">…or a form I have</option>
              {forms.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </Select>
          ) : null}
          {calendars.length ? (
            <Select aria-label="Pop-up with a booking calendar" className="w-auto flex-1" value="" disabled={busy} onChange={(e) => e.target.value && addCalendar(e.target.value)}>
              <option value="">Book a call: a calendar…</option>
              {calendars.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          ) : null}
          {products.some((x) => !x.archived) ? (
            <Select aria-label="Pop-up with an order form" className="w-auto flex-1" value="" disabled={busy} onChange={(e) => e.target.value && addProduct(e.target.value)}>
              <option value="">Buy now: an order form…</option>
              {products.filter((x) => !x.archived).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </Select>
          ) : null}
          {busy ? <Loader2 className="size-4 animate-spin text-muted" /> : null}
        </div>
      ) : null}
      <FormDrawer open={creating} onOpenChange={setCreating} title="New pop-up form" embed={{ mode: "popup" }} />
    </div>
  );
}

/** Under a pop-up's form, calendar or product: why it won't open on the live page (deleted, or an archived product). */
function WontOpen({ what, missing, archived }: { what: string; missing: boolean; archived?: boolean }) {
  if (!missing && !archived) return null;
  return (
    <p role="alert" className="mt-1.5 text-xs font-medium text-danger" data-popup-problem>
      {missing ? `This ${what} can't be found (deleted?), so the pop-up won't open. Choose another or remove the pop-up.` : `This ${what} is archived, so the pop-up won't open until it's active again.`}
    </p>
  );
}

/**
 * This pop-up on this page (docs/FUNNELS.md "Pop-up numbers"): "Last 30 days: opened for 42 people · 7 sent the form
 * (17%)", "… · 3 booked (7%)" for a calendar; order form and message pop-ups only count openings.
 */
export function popupNumbersLine(p: Pick<PagePopupEntry, "formId" | "calendarId">, n: PagePopupNumbers): string {
  const base = `Last 30 days: opened for ${n.visitors.toLocaleString("en-IN")} ${n.visitors === 1 ? "person" : "people"}`;
  if (!p.formId && !p.calendarId) return base;
  const rate = n.visitors ? ` (${Math.round(Math.min(1, n.conversions / n.visitors) * 100)}%)` : "";
  return `${base} · ${n.conversions.toLocaleString("en-IN")} ${p.formId ? "sent the form" : "booked"}${rate}`;
}

/** "Last 30 days: 42 saw it · 7 sent (17%)" (people, not views; the form's numbers wherever it shows). */
export function numbersLine(n: PopupFormNumbers): string {
  const rate = n.visitors ? ` (${Math.round(Math.min(1, n.submissions / n.visitors) * 100)}%)` : "";
  return `Last 30 days: ${n.visitors.toLocaleString("en-IN")} saw it · ${n.submissions.toLocaleString("en-IN")} sent${rate}`;
}

/**
 * Every link a page holds (keys ending in "Href", at any depth): which pop-ups a button opens already. Pass the
 * sections and, on a page tree, the tree too (`sectionHrefs([content.sections, content.root])`): its button elements
 * keep their link in `props.href`.
 */
export function sectionHrefs(sections: unknown[]): Set<string> {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === "string" && /href$/i.test(k)) out.add(x.trim());
      else walk(x);
    }
  };
  walk(sections);
  return out;
}
