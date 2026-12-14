"use server";

import {
  calendarChoices,
  createCalendarQuick,
  createFormForPage,
  embedCalendar,
  embedForm,
  embedOrderForm,
  formChoices,
  pageFunnelPlace,
  pagePopupNumbers,
  popupFormNumbers,
  embedProductChoices,
  type ButtonTargets,
  type PageFunnelPlace,
  type PagePopupInput,
  type PagePopupNumbers,
  type PopupFormNumbers,
  type SubmitAction,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/**
 * The page builder's "create in place" drawers (docs/FUNNELS.md "Create in place"): each makes the real record (a form,
 * a calendar, a product) and puts it on the page's draft in one step, as the signed-in person (RLS). The editor saves
 * its own changes first and reloads the page afterwards.
 */

async function scopeFor(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "funnels");
  return { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId, timezone: ctx.subAccount.timezone ?? undefined };
}
const editorPath = (subAccountId: string, pageId: string) => `/s/${subAccountId}/pages/${pageId}`;

export type EmbedInfo = {
  funnel: PageFunnelPlace | null;
  forms: { id: string; name: string }[];
  calendars: { id: string; name: string }[];
  /** `archived`: the account's archived products, which order forms and "Buy now" pop-ups can't sell. */
  products: { id: string; name: string; archived?: boolean }[];
};

/** What the drawers offer: the page's funnel (its next step and page steps) and the account's forms, calendars and products. */
export async function pageEmbedInfoAction(subAccountId: string, pageId: string): Promise<DataResult<EmbedInfo>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "funnels");
    return asUser(async (tx) => ({
      funnel: await pageFunnelPlace(tx, subAccountId, pageId),
      forms: (await formChoices(tx, subAccountId)).map((f) => ({ id: f.id, name: f.name })),
      calendars: await calendarChoices(tx, subAccountId).then((l) => l.map((c) => ({ id: c.id, name: c.name }))).catch(() => []),
      products: await embedProductChoices(tx, subAccountId),
    }));
  });
}

/**
 * The Pop-ups panel's numbers over the last 30 days: each pop-up's openings and conversions on this page (`popups`, by
 * pop-up id), and each pop-up form's numbers wherever it shows (`forms`, by form id).
 */
export async function popupNumbersAction(
  subAccountId: string,
  pageId: string,
  formIds: string[],
): Promise<DataResult<{ popups: Record<string, PagePopupNumbers>; forms: Record<string, PopupFormNumbers> }>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "funnels");
    return asUser(async (tx) => ({
      popups: await pagePopupNumbers(tx, subAccountId, pageId, 30),
      forms: formIds.length ? await popupFormNumbers(tx, subAccountId, formIds.slice(0, 20), 30) : {},
    }));
  });
}

export type FormDraftField = { kind: string; label?: string; required?: boolean; options?: string[]; param?: string };
export type FormEmbedTarget =
  | { mode: "inline"; sectionId?: string }
  | { mode: "popup"; popup?: Partial<PagePopupInput>; popupId?: string }
  | { mode: "cta"; popup?: Partial<PagePopupInput>; buttons: ButtonTargets };

/** Creates a form and puts it on the page (inline, as a pop-up, or as a pop-up a button opens). */
export async function createFormInPlaceAction(
  subAccountId: string,
  pageId: string,
  input: { name: string; fields: FormDraftField[]; submitLabel?: string; tags?: string[]; submitAction: SubmitAction; embed: FormEmbedTarget | null },
): Promise<DataResult<{ formId: string; popupHref: string | null; redirectUrl: string | null; note: string | null }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(subAccountId);
    const out = await asUser(async (tx) => {
      const made = await createFormForPage(tx, scope, {
        name: input.name,
        fields: input.fields,
        settings: { ...(input.submitLabel ? { submitLabel: input.submitLabel } : {}), ...(input.tags?.length ? { tags: input.tags } : {}), theme: { matchPage: true } },
        submitAction: input.submitAction,
        pageId,
      });
      const placed = input.embed
        ? await embedForm(tx, scope, {
            pageId,
            formId: made.form.id,
            mode: input.embed.mode,
            ...(input.embed.mode === "inline" ? { sectionId: input.embed.sectionId } : {}),
            ...(input.embed.mode !== "inline" ? { popup: input.embed.popup as Record<string, unknown> | undefined } : {}),
            ...(input.embed.mode === "popup" ? { popupId: input.embed.popupId } : {}),
            ...(input.embed.mode === "cta" ? { buttons: input.embed.buttons } : {}),
          })
        : null;
      return { formId: made.form.id, popupHref: placed?.popup?.href ?? null, redirectUrl: made.redirectUrl, note: made.note };
    });
    revalidatePath(editorPath(subAccountId, pageId));
    return out;
  });
}

/** Puts an existing form in a pop-up (new or `popupId`), optionally opened by chosen buttons. */
export async function formPopupAction(
  subAccountId: string,
  pageId: string,
  input: { formId: string; popup?: Partial<PagePopupInput>; popupId?: string; buttons?: ButtonTargets },
): Promise<DataResult<{ popupHref: string | null }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(subAccountId);
    const placed = await asUser((tx) =>
      embedForm(tx, scope, { pageId, formId: input.formId, mode: input.buttons ? "cta" : "popup", popup: input.popup as Record<string, unknown> | undefined, popupId: input.popupId, buttons: input.buttons }),
    );
    revalidatePath(editorPath(subAccountId, pageId));
    return { popupHref: placed.popup?.href ?? null };
  });
}

/** A "Book a call" pop-up with one of the account's calendars, opened by `buttons` (a button's "When clicked"). */
export async function calendarPopupAction(subAccountId: string, pageId: string, input: { calendarId: string; buttons: ButtonTargets }): Promise<DataResult<{ popupHref: string | null }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(subAccountId);
    const placed = await asUser((tx) => embedCalendar(tx, scope, { pageId, calendarId: input.calendarId, mode: "cta", buttons: input.buttons }));
    revalidatePath(editorPath(subAccountId, pageId));
    return { popupHref: placed.popup?.href ?? null };
  });
}

/**
 * Creates a booking calendar and puts it on the page: `sectionId` (that booking section, else a new one), or with
 * `popupButtons` a "Book a call" pop-up those buttons open.
 */
export async function createCalendarInPlaceAction(
  subAccountId: string,
  pageId: string,
  input: { name: string; durationMinutes: number; location?: string | null; confirmationMessage?: string | null; weeklyHours?: Record<string, { start: string; end: string }[]>; sectionId?: string; popupButtons?: ButtonTargets },
): Promise<DataResult<{ calendarId: string; created: boolean }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(subAccountId);
    await requireModule(subAccountId, "calendars");
    const out = await asUser(async (tx) => {
      const cal = await createCalendarQuick(tx, scope, { name: input.name, durationMinutes: input.durationMinutes, location: input.location, confirmationMessage: input.confirmationMessage, weeklyHours: input.weeklyHours, reuse: false });
      if (input.popupButtons) await embedCalendar(tx, scope, { pageId, calendarId: cal.calendarId, mode: "cta", buttons: input.popupButtons });
      else await embedCalendar(tx, scope, { pageId, calendarId: cal.calendarId, sectionId: input.sectionId });
      return { calendarId: cal.calendarId, created: cal.created };
    });
    revalidatePath(editorPath(subAccountId, pageId));
    return out;
  });
}

/** Puts an order form on the page: an existing product or a new one-time product, with its order bump and upsell. */
export async function orderFormInPlaceAction(
  subAccountId: string,
  pageId: string,
  input: {
    productId?: string;
    product?: { name: string; price: number; description?: string | null };
    bump?: { productId: string | null; headline?: string | null };
    upsell?: { productId: string | null; headline?: string | null };
    sectionId?: string;
    /** A "Buy now" pop-up these buttons open, instead of an order form section. */
    popupButtons?: ButtonTargets;
  },
): Promise<DataResult<{ productId: string }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(subAccountId);
    await requireModule(subAccountId, "payments");
    const { popupButtons, ...rest } = input;
    const place = popupButtons ? { mode: "cta" as const, buttons: popupButtons, sectionId: undefined } : {};
    const out = await asUser((tx) => embedOrderForm(tx, scope, { pageId, ...rest, ...place, product: rest.product ? { ...rest.product, currency: "INR" } : undefined }));
    revalidatePath(editorPath(subAccountId, pageId));
    return { productId: out.productId };
  });
}
