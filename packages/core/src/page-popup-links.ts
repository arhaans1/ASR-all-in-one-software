/**
 * The parts of a page's pop-ups (page-popups.ts) that the published page itself runs: which link opens which pop-up,
 * the old single pop-up read as "main", and where a pop-up is remembered in the browser. No zod, so the light page
 * script stays small (docs/FUNNELS.md "Speed").
 */
import type { PagePopupEntry, PopupTrigger } from "./page-popups";

export const MAIN_POPUP_ID = "main";

/** The old single pop-up (page-schema's popupSchema), as far as this file needs it. */
export type LegacyPopup = {
  formId: string | null;
  heading: string | null;
  subheading: string | null;
  image?: string | null;
  kicker?: string | null;
  price?: string | null;
  offer?: string | null;
  autoOpen?: "off" | "delay" | "scroll" | "exit";
  autoDelay?: number;
  autoScroll?: number;
  autoRepeat?: "visit" | "week" | "always";
};

type WithPopups = { popup?: LegacyPopup | null; popups?: PagePopupEntry[] | null };

/** A new pop-up id ("pp-" and 8 letters or digits). */
export function newPopupId(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  return `pp-${Array.from(bytes, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("")}`;
}

/** The link that opens a pop-up: "#popup" for the page's main one, "#popup:<id>" for the others. */
export function popupHref(id: string): string {
  return id === MAIN_POPUP_ID ? "#popup" : `#popup:${id}`;
}

/** The pop-up a link opens ("main" for "#popup"), or null (also for "#popup:<form id>", which the forms script opens). */
export function popupIdFromHref(href: string | null | undefined): string | null {
  const v = (href ?? "").trim();
  if (v === "#popup") return MAIN_POPUP_ID;
  const m = /^#popup:(pp-[a-z0-9]{4,20})$/.exec(v);
  return m ? m[1]! : null;
}

/** The old single pop-up as a list entry ("main"). */
export function fromLegacyPopup(p: LegacyPopup): PagePopupEntry {
  const trigger: PopupTrigger = p.autoOpen && p.autoOpen !== "off" ? p.autoOpen : "click";
  return {
    id: MAIN_POPUP_ID,
    name: "Pop-up form",
    formId: p.formId,
    heading: p.heading ?? null,
    subheading: p.subheading ?? null,
    image: p.image ?? null,
    kicker: p.kicker ?? null,
    price: p.price ?? null,
    offer: p.offer ?? null,
    trigger,
    ...(p.autoDelay ? { delaySeconds: p.autoDelay } : {}),
    ...(p.autoScroll ? { scrollPercent: p.autoScroll } : {}),
    frequency: p.autoRepeat ?? "visit",
    size: "md",
    position: "center",
  };
}

/** A "main" entry back in the old single pop-up's shape (v1 pages). Size and position aren't kept there. */
export function toLegacyPopup(p: PagePopupEntry): LegacyPopup {
  return {
    formId: p.formId,
    heading: p.heading ?? null,
    subheading: p.subheading ?? null,
    image: p.image ?? null,
    kicker: p.kicker ?? null,
    price: p.price ?? null,
    offer: p.offer ?? null,
    ...(p.trigger !== "click" ? { autoOpen: p.trigger } : {}),
    ...(p.delaySeconds ? { autoDelay: p.delaySeconds } : {}),
    ...(p.scrollPercent ? { autoScroll: p.scrollPercent } : {}),
    ...(p.trigger !== "click" ? { autoRepeat: p.frequency } : {}),
  };
}

/** Every pop-up of a page, the old single one first (as "main"). */
export function pagePopups(content: WithPopups): PagePopupEntry[] {
  const list: PagePopupEntry[] = [];
  if (content.popup?.formId) list.push(fromLegacyPopup(content.popup));
  for (const p of content.popups ?? []) if (!list.some((x) => x.id === p.id)) list.push(p);
  return list;
}

/** v2 pages: the old single pop-up moved into the list (lossless; "#popup" links keep opening it). */
export function upgradePopups(content: WithPopups): PagePopupEntry[] {
  return pagePopups(content);
}

/** The forms a page's pop-ups show. */
export function popupFormIds(content: WithPopups): string[] {
  return [...new Set(pagePopups(content).flatMap((p) => (p.formId ? [p.formId] : [])))];
}

/** The booking calendars a page's pop-ups show ("Book a call" pop-ups). */
export function popupCalendarIds(content: WithPopups): string[] {
  return [...new Set(pagePopups(content).flatMap((p) => (p.calendarId ? [p.calendarId] : [])))];
}

/** What a pop-up shows: a form, a booking calendar ("Book a call"), a product's order form ("Buy now") or a message. */
export type PopupKind = "form" | "calendar" | "order_form" | "message";
export function popupKind(p: Pick<PagePopupEntry, "formId" | "calendarId" | "productId">): PopupKind {
  return p.formId ? "form" : p.calendarId ? "calendar" : p.productId ? "order_form" : "message";
}

/** The products whose order forms a page's pop-ups show ("Buy now" pop-ups). */
export function popupProductIds(content: WithPopups): string[] {
  return [...new Set(pagePopups(content).flatMap((p) => (p.productId ? [p.productId] : [])))];
}

/** The pop-up header fields in the shape popup-header's layering takes. */
export function popupHeaderOf(p: Pick<PagePopupEntry, "heading" | "image" | "kicker" | "price" | "offer">) {
  return { title: p.heading ?? null, image: p.image ?? null, kicker: p.kicker ?? null, price: p.price ?? null, offer: p.offer ?? null };
}

/** The browser storage key that remembers a pop-up opened by itself (the old one keeps its form-based key). */
export function popupStorageKey(p: Pick<PagePopupEntry, "id" | "formId">): string {
  return p.id === MAIN_POPUP_ID && p.formId ? `asr_popup_${p.formId}` : `asr_popup_${p.id}`;
}

/**
 * The editor's copy of a v1 page with these pop-ups, without checking them (withPagePopups in page-popups.ts checks;
 * saving the page checks too, so a half-typed pop-up shows as a save error instead of blocking the typing).
 */
export function applyPagePopups<T extends WithPopups>(content: T, list: PagePopupEntry[]): T {
  const main = list.find((p) => p.id === MAIN_POPUP_ID && p.formId);
  const rest = list.filter((p) => p.id !== MAIN_POPUP_ID);
  const next = { ...content, popup: main ? toLegacyPopup(main) : null } as T;
  if (rest.length) next.popups = rest;
  else delete next.popups;
  return next;
}
