import type { ContactQuery } from "@asr/core";

/**
 * What the contacts list leaves for the contact page (docs/CONTACTS.md "Contact page"), in this tab's sessionStorage:
 * the list's address (smart list, filters, tag), its query for loading further pages, the total, and the ids of the
 * page it showed from `offset`. The contact page uses it for "3 of 128", previous / next, J / K and "‹ Contacts".
 */
export type ListContext = {
  /** The list's address without `page=`. */
  base: string;
  /** The open smart list's name, or a description of the filters, or null for all contacts. */
  label: string | null;
  query: ContactQuery;
  total: number;
  /** The place of ids[0] in the whole list. */
  offset: number;
  ids: string[];
};

export const LIST_PAGE = 50;
const key = (subAccountId: string) => `asr:contacts-list:${subAccountId}`;

export function readListContext(subAccountId: string): ListContext | null {
  try {
    const raw = window.sessionStorage.getItem(key(subAccountId));
    const v = raw ? (JSON.parse(raw) as ListContext) : null;
    return v && Array.isArray(v.ids) && typeof v.base === "string" ? v : null;
  } catch {
    return null;
  }
}

export function writeListContext(subAccountId: string, value: ListContext) {
  try {
    window.sessionStorage.setItem(key(subAccountId), JSON.stringify(value));
  } catch {
    // Blocked storage: the contact page just shows no arrows.
  }
}

/** The list page that has the contact at `position` (0-based). */
export function listPageHref(base: string, position: number) {
  const page = Math.floor(Math.max(0, position) / LIST_PAGE) + 1;
  return page === 1 ? base : `${base}${base.includes("?") ? "&" : "?"}page=${page}`;
}

/** Adds a page of ids next to the ones already known (or starts again from it when it isn't next to them). */
export function mergeListIds(ctx: ListContext, offset: number, ids: string[]): ListContext {
  if (offset === ctx.offset + ctx.ids.length) {
    const all = [...ctx.ids, ...ids];
    const drop = Math.max(0, all.length - 1000);
    return { ...ctx, offset: ctx.offset + drop, ids: all.slice(drop) };
  }
  if (offset + ids.length === ctx.offset) return { ...ctx, offset, ids: [...ids, ...ctx.ids].slice(0, 1000) };
  return { ...ctx, offset, ids };
}
