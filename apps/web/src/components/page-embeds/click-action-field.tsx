"use client";

import { popupHref, popupIdFromHref } from "@asr/core/page-popup-links";
import { CalendarPlus, Loader2, Plus, ShoppingCart } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { LibraryLinkPicker } from "../library-link-picker";
import { Button } from "../ui/button";
import { Input, Label, Select } from "../ui/form";
import { calendarPopupAction, formPopupAction } from "./actions";
import { CalendarDrawer } from "./calendar-drawer";
import { usePageEmbeds } from "./embeds-context";
import { FormDrawer } from "./form-drawer";
import { OrderFormDrawer } from "./order-form-drawer";

type Mode = "link" | "popup" | "scroll" | "step";

const SCROLL_LABELS: Record<string, string> = {
  form: "The form",
  booking: "The booking calendar",
  checkout: "The order form",
  pricing: "Pricing",
  faq: "Questions",
  features: "Features",
  testimonials: "Testimonials",
  video: "The video",
};

/**
 * A button's "When clicked" (docs/FUNNELS.md "Create in place", mockup 01): go to a link, open a pop-up (one of the
 * page's, an existing form in a new pop-up, or a new form made right here), scroll to a section, or go to a funnel step.
 * `sectionId` and `path` say which button this is, so a pop-up made here is wired to it on the server.
 */
export function ClickActionField({
  value,
  onChange,
  sectionId,
  path,
  label = "When clicked",
  bare = false,
}: {
  value: string;
  onChange: (href: string) => void;
  sectionId: string;
  path: string;
  label?: string;
  /** The caller shows the label itself. */
  bare?: boolean;
}) {
  const embeds = usePageEmbeds();
  const [creating, setCreating] = useState(false);
  const [creatingCalendar, setCreatingCalendar] = useState(false);
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [busy, start] = useTransition();
  const popups = embeds?.popups ?? [];
  const steps = embeds?.info?.funnel?.steps.filter((s) => !s.current && s.url) ?? [];
  const forms = embeds?.info?.forms ?? [];
  const calendars = embeds?.info?.calendars ?? [];
  const products = embeds?.info?.products ?? [];
  const anchors = [...new Set((embeds?.sections ?? []).map((s) => s.type))].filter((t) => SCROLL_LABELS[t]);
  const href = value.trim();
  const inferred: Mode = popupIdFromHref(href) ? "popup" : steps.some((s) => s.url === href) ? "step" : href.startsWith("#") && href.length > 1 ? "scroll" : "link";
  const [chosen, setChosen] = useState<Mode | null>(null);
  const mode = chosen ?? inferred;
  // Buttons the server can point at a new pop-up (core wirePageButtons: section buttons, and a page tree's button
  // elements as "href"); other links choose one of the page's pop-ups.
  const wireable = /^(href|ctaHref|secondaryCtaHref|plans\.\d+\.ctaHref)$/.test(path);

  if (!embeds) {
    // Outside the page builder: a plain link field.
    return (
      <div>
        {bare ? null : <Label>{label}</Label>}
        <Input aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />
        <LibraryLinkPicker className="mt-1.5" onLink={onChange} label="Link to a Library file" />
      </div>
    );
  }

  const openFormInPopup = (formId: string) =>
    start(async () => {
      if (!(await embeds.saveFirst())) return;
      const res = await formPopupAction(embeds.subAccountId, embeds.pageId, { formId, buttons: [{ sectionId, path }] });
      if (!res.ok) return void toast.error(res.error);
      toast.success("The button now opens that form in a pop-up.");
      embeds.reload();
    });
  // "Book a call": the calendar in a pop-up this button opens (docs/FUNNELS.md "Pop-ups").
  const openCalendarInPopup = (calendarId: string) =>
    start(async () => {
      if (!(await embeds.saveFirst())) return;
      const res = await calendarPopupAction(embeds.subAccountId, embeds.pageId, { calendarId, buttons: [{ sectionId, path }] });
      if (!res.ok) return void toast.error(res.error);
      toast.success("The button now opens that calendar in a pop-up.");
      embeds.reload();
    });

  return (
    <div className="space-y-2" data-click-action>
      {bare ? null : <Label htmlFor={`click-${sectionId}-${path}`}>{label}</Label>}
      <Select id={`click-${sectionId}-${path}`} aria-label={bare ? `${label}: when clicked` : undefined} value={mode} onChange={(e) => setChosen(e.target.value as Mode)}>
        <option value="link">Go to a link</option>
        <option value="popup">Open a pop-up (form, calendar or order form)</option>
        <option value="scroll">Scroll to a section</option>
        {steps.length ? <option value="step">Go to a funnel step</option> : null}
      </Select>

      {mode === "link" ? (
        <>
          <Input aria-label="Link" value={href.startsWith("#popup") ? "" : value} placeholder="https://… or /page" onChange={(e) => onChange(e.target.value)} />
          <LibraryLinkPicker subAccountId={embeds.subAccountId} onLink={onChange} label="Link to a Library file" />
        </>
      ) : null}

      {mode === "popup" ? (
        <div className="space-y-2">
          {popups.length ? (
            <Select aria-label="Pop-up" value={popupIdFromHref(href) ?? ""} onChange={(e) => e.target.value && onChange(popupHref(e.target.value))}>
              <option value="">Choose a pop-up…</option>
              {popups.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.formId
                    ? ` (${forms.find((f) => f.id === p.formId)?.name ?? "form"})`
                    : p.calendarId
                      ? ` (calendar: ${calendars.find((c) => c.id === p.calendarId)?.name ?? "booking"})`
                      : p.productId
                        ? ` (order form: ${products.find((x) => x.id === p.productId)?.name ?? "product"})`
                        : " (message)"}
                </option>
              ))}
            </Select>
          ) : null}
          {wireable ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => setCreating(true)} disabled={busy} data-create-popup-form>
              <Plus /> Create new form
            </Button>
            {forms.length ? (
              <Select aria-label="Use an existing form" className="w-auto flex-1" value="" disabled={busy} onChange={(e) => e.target.value && openFormInPopup(e.target.value)}>
                <option value="">…or use a form I have</option>
                {forms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </Select>
            ) : null}
            {busy ? <Loader2 className="size-4 animate-spin text-muted" /> : null}
          </div>
          ) : null}
          {wireable ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => setCreatingCalendar(true)} disabled={busy} data-create-popup-calendar>
              <CalendarPlus /> Book a call: new calendar
            </Button>
            {calendars.length ? (
              <Select aria-label="Book a call with a calendar I have" className="w-auto flex-1" value="" disabled={busy} onChange={(e) => e.target.value && openCalendarInPopup(e.target.value)}>
                <option value="">…or a calendar I have</option>
                {calendars.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            ) : null}
            <Button size="sm" variant="secondary" onClick={() => setCreatingOrder(true)} disabled={busy} data-create-popup-order>
              <ShoppingCart /> Buy now: order form
            </Button>
          </div>
          ) : popups.length ? null : (
            <p className="text-xs text-muted">This page has no pop-up yet. Add one under ⋯ → Pop-ups, then choose it here.</p>
          )}
        </div>
      ) : null}

      {mode === "scroll" ? (
        <Select aria-label="Section" value={href.startsWith("#") && !href.startsWith("#popup") ? href : ""} onChange={(e) => e.target.value && onChange(e.target.value)}>
          <option value="">Choose a section…</option>
          {anchors.map((t) => (
            <option key={t} value={`#${t}`}>
              {SCROLL_LABELS[t]}
            </option>
          ))}
          <option value="#contact">The last section</option>
        </Select>
      ) : null}

      {mode === "step" ? (
        <Select aria-label="Funnel step" value={steps.some((s) => s.url === href) ? href : ""} onChange={(e) => e.target.value && onChange(e.target.value)}>
          <option value="">Choose a step…</option>
          {steps.map((s) => (
            <option key={s.url!} value={s.url!}>
              {s.name}
            </option>
          ))}
        </Select>
      ) : null}

      {wireable ? (
      <FormDrawer
        open={creating}
        onOpenChange={setCreating}
        title="New pop-up form"
        embed={{ mode: "cta", buttons: [{ sectionId, path }] }}
      />
      ) : null}
      {wireable ? <CalendarDrawer open={creatingCalendar} onOpenChange={setCreatingCalendar} popupButtons={[{ sectionId, path }]} /> : null}
      {wireable ? <OrderFormDrawer open={creatingOrder} onOpenChange={setCreatingOrder} popupButtons={[{ sectionId, path }]} /> : null}
    </div>
  );
}
