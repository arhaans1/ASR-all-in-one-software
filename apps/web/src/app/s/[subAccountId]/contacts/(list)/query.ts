import { encodeFilter, type ContactFilter } from "@asr/core/contact-filter";

/**
 * The contacts list's address (docs/CONTACTS.md): `list=` opens a smart list, `f=` holds the filters being edited
 * (left out when they're the list's own), `tag=` is the old single-tag filter.
 */
export function contactsHref(base: string, opts: { list?: string | null; filter?: ContactFilter; listFilter?: ContactFilter | null; tag?: string }): string {
  const params = new URLSearchParams();
  if (opts.list) params.set("list", opts.list);
  const f = opts.filter ? encodeFilter(opts.filter) : "";
  const own = opts.listFilter ? encodeFilter(opts.listFilter) : "";
  if (f && f !== own) params.set("f", f);
  else if (!f && opts.list) params.set("f", "");
  if (opts.tag) params.set("tag", opts.tag);
  const s = params.toString();
  return s ? `${base}?${s}` : base;
}
