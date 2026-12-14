/**
 * The contacts list's columns (docs/CONTACTS.md "Choose columns"), like GoHighLevel's "Manage fields" on the contacts
 * table: each person picks which columns they see and in what order, including custom fields ("cf:<key>"). The choice
 * is kept per account in a browser cookie, so it needs no database and works the same for every role.
 * Browser-safe: no database imports, so the column picker can use it too.
 */

import { LIFECYCLE_LABELS, type LifecycleStage } from "./contact-lifecycle";

export type ContactColumn = { key: string; label: string };

/** Built-in columns, in the order the picker lists them. The name is always shown first and isn't listed. */
export const CONTACT_COLUMNS: readonly ContactColumn[] = [
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "tags", label: "Tags" },
  { key: "company", label: "Company" },
  { key: "source", label: "Source" },
  { key: "owner", label: "Owner" },
  { key: "lead_score", label: "Lead score" },
  { key: "stage", label: "Lifecycle stage" },
  { key: "dnd", label: "Do not disturb" },
  { key: "email_status", label: "Email status" },
  { key: "added", label: "Added" },
  { key: "updated", label: "Updated" },
];

export const DEFAULT_CONTACT_COLUMNS: readonly string[] = ["email", "phone", "tags", "added"];
export const CONTACT_COLUMNS_MAX = 12;
/** A custom field's column key. */
export const customFieldColumn = (fieldKey: string) => `cf:${fieldKey}`;

/** The cookie holding one account's choice ("email,phone,cf:city"). */
export const contactColumnsCookie = (subAccountId: string) => `contact_cols_${subAccountId.replace(/[^a-zA-Z0-9-]/g, "")}`;

/** Every column the picker offers for this account: the built-in ones, then each contact custom field. */
export function contactColumnOptions(fields: { key: string; label: string }[]): ContactColumn[] {
  return [...CONTACT_COLUMNS, ...fields.map((f) => ({ key: customFieldColumn(f.key), label: f.label }))];
}

/**
 * Reads a saved choice: known keys only (a deleted custom field just drops out), each once, at most 12. Nothing saved,
 * or nothing left, gives the default columns. An empty string is a saved "name only" choice.
 */
export function parseContactColumns(raw: string | undefined | null, options: ContactColumn[]): string[] {
  if (raw === undefined || raw === null) return [...DEFAULT_CONTACT_COLUMNS];
  if (raw.trim() === "-") return [];
  const known = new Set(options.map((o) => o.key));
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const key = part.trim();
    if (key && known.has(key) && !out.includes(key)) out.push(key);
    if (out.length >= CONTACT_COLUMNS_MAX) break;
  }
  return out.length ? out : [...DEFAULT_CONTACT_COLUMNS];
}

/** What the cookie stores for a choice ("-" for no extra columns, so it isn't read as "nothing saved"). */
export function serializeContactColumns(keys: string[]): string {
  const clean = [...new Set(keys.map((k) => k.trim()).filter(Boolean))].slice(0, CONTACT_COLUMNS_MAX);
  return clean.length ? clean.join(",") : "-";
}

const DND_LABEL: Record<string, string> = { email: "Email", whatsapp: "WhatsApp" };
const EMAIL_STATUS_LABEL: Record<string, string> = { ok: "", bounced: "Bounced", complained: "Marked as spam" };

export type ColumnContact = {
  email: string | null;
  phone: string | null;
  tags: string[];
  companyName: string | null;
  source: string | null;
  ownerUserId: string | null;
  leadScore: number;
  dndChannels: string[];
  emailStatus: string;
  createdAt: Date;
  updatedAt: Date;
  customFields: Record<string, unknown>;
  /** Lifecycle stage (contact-lifecycle.ts), when the page loaded it for the "stage" column. */
  stage?: LifecycleStage;
};

/**
 * One contact's cells for the chosen columns: text, or a list for tags. The page passes its own date and custom field
 * formatting (custom-fields.ts formatCustomValue) and the owners' names, so this file stays free of server code.
 */
export function contactCells(
  c: ColumnContact,
  columns: string[],
  fmt: { date: (d: Date) => string; owner: (userId: string) => string; custom: (fieldKey: string, value: unknown) => string; phone?: (e164: string) => string },
): Record<string, string | string[]> {
  const cells: Record<string, string | string[]> = {};
  for (const key of columns) {
    if (key.startsWith("cf:")) {
      const fieldKey = key.slice(3);
      cells[key] = fmt.custom(fieldKey, c.customFields?.[fieldKey]);
      continue;
    }
    switch (key) {
      case "email":
        cells[key] = c.email ?? "";
        break;
      case "phone":
        cells[key] = c.phone ? (fmt.phone?.(c.phone) ?? c.phone) : "";
        break;
      case "tags":
        cells[key] = c.tags;
        break;
      case "company":
        cells[key] = c.companyName ?? "";
        break;
      case "source":
        cells[key] = c.source ?? "";
        break;
      case "owner":
        cells[key] = c.ownerUserId ? fmt.owner(c.ownerUserId) : "";
        break;
      case "lead_score":
        cells[key] = String(c.leadScore);
        break;
      case "stage":
        cells[key] = c.stage ? LIFECYCLE_LABELS[c.stage] : "";
        break;
      case "dnd":
        cells[key] = c.dndChannels.map((ch) => DND_LABEL[ch] ?? ch).join(", ");
        break;
      case "email_status":
        cells[key] = EMAIL_STATUS_LABEL[c.emailStatus] ?? c.emailStatus;
        break;
      case "added":
        cells[key] = fmt.date(c.createdAt);
        break;
      case "updated":
        cells[key] = fmt.date(c.updatedAt);
        break;
    }
  }
  return cells;
}

/** Columns the table can be sorted by (a header click); custom fields aren't sortable. */
export const SORTABLE_CONTACT_COLUMNS = ["name", "email", "phone", "company", "source", "owner", "lead_score", "added", "updated"] as const;
export type ContactSortKey = (typeof SORTABLE_CONTACT_COLUMNS)[number];
export type ContactSort = { key: ContactSortKey; desc: boolean };
/** Newest first, as the list has always been. */
export const DEFAULT_CONTACT_SORT: ContactSort = { key: "added", desc: true };
const SORTABLE = new Set<string>(SORTABLE_CONTACT_COLUMNS);
export const isSortableContactColumn = (key: string): key is ContactSortKey => SORTABLE.has(key);

/** The cookie holding one account's sort ("-added", "name"). */
export const contactSortCookie = (subAccountId: string) => `contact_sort_${subAccountId.replace(/[^a-zA-Z0-9-]/g, "")}`;

/** Reads a saved sort: "name" is A to Z, "-name" Z to A. Anything unknown gives newest first. */
export function parseContactSort(raw: string | undefined | null): ContactSort {
  const v = (raw ?? "").trim();
  const desc = v.startsWith("-");
  const key = desc ? v.slice(1) : v;
  return isSortableContactColumn(key) ? { key, desc } : { ...DEFAULT_CONTACT_SORT };
}

export const serializeContactSort = (s: ContactSort) => `${s.desc ? "-" : ""}${s.key}`;

/**
 * The sort after clicking a column's header: the same column flips direction; another column starts A to Z for text
 * and newest / highest first for dates and lead score.
 */
export function nextContactSort(current: ContactSort, key: ContactSortKey): ContactSort {
  if (current.key === key) return { key, desc: !current.desc };
  return { key, desc: key === "added" || key === "updated" || key === "lead_score" };
}
