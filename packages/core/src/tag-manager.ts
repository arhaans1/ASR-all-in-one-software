/**
 * Tag manager (GHL's Settings › Tags, docs/CONTACTS.md "Manage tags"): every tag in a client account with how many
 * contacts have it and what uses it; rename a tag everywhere (renaming into a tag that already exists merges them),
 * or delete it from every contact. Runs as the signed-in person, so row-level security decides what changes.
 *
 * Renaming or deleting doesn't count as "tag added" / "tag removed" for automations: nobody is enrolled or taken out
 * because of it (the same switch the contact merge uses).
 */
import { broadcasts, calendars, contacts, contactSmartLists, contactTags, forms, products, webinars, workflows, type UserTx } from "@asr/db";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { z } from "zod";
import { UserFacingError } from "./errors";

export const tagNameInput = z.string().trim().min(1, "Enter a tag").max(50, "Tags can be up to 50 characters");

export type TagUseKind = "automation" | "smart_list" | "broadcast" | "form" | "calendar" | "product" | "webinar";
export type TagUse = { kind: TagUseKind; id: string; name: string };
export const TAG_USE_LABELS: Record<TagUseKind, string> = {
  automation: "Automation",
  smart_list: "Smart list",
  broadcast: "Broadcast",
  form: "Form",
  calendar: "Calendar",
  product: "Product",
  webinar: "Webinar",
};

/** Keys whose value is one tag, and keys whose value is a list of tags, in automations, filters, audiences and forms. */
const TAG_KEYS = new Set(["tag"]);
const TAG_LIST_KEYS = new Set(["tags", "tagsAll", "tagsAny", "tagsNone", "excludeTags", "blockedTags", "addTags"]);

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A tag list with `from` (any case) swapped for `to`, without a second copy when the list already has `to`. */
export function renameInList(list: readonly string[], from: string, to: string): string[] {
  const out: string[] = [];
  for (const t of list.map((x) => (same(x, from) ? to : x))) if (!out.some((o) => same(o, t))) out.push(t);
  return out;
}

/** Does this JSON (an automation's trigger or steps, a filter, an audience, a form) use the tag? */
export function usesTag(value: unknown, tag: string): boolean {
  if (Array.isArray(value)) return value.some((v) => usesTag(v, tag));
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([k, v]) =>
    TAG_KEYS.has(k) && typeof v === "string"
      ? same(v, tag)
      : TAG_LIST_KEYS.has(k) && Array.isArray(v) && v.every((x) => typeof x === "string")
        ? v.some((x) => same(x as string, tag))
        : usesTag(v, tag),
  );
}

/** The same JSON with the tag renamed wherever it's used as a tag (nested if/else branches included). */
export function renameInJson<T>(value: T, from: string, to: string): T {
  if (Array.isArray(value)) return value.map((v) => renameInJson(v, from, to)) as T;
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      TAG_KEYS.has(k) && typeof v === "string"
        ? same(v, from)
          ? to
          : v
        : TAG_LIST_KEYS.has(k) && Array.isArray(v) && v.every((x) => typeof x === "string")
          ? renameInList(v as string[], from, to)
          : renameInJson(v, from, to),
    ]),
  ) as T;
}

type Source = {
  kind: TagUseKind;
  table: PgTable;
  id: AnyPgColumn;
  name: AnyPgColumn;
  subAccountId: AnyPgColumn;
  /** JSON columns searched with usesTag / renameInJson. */
  json?: Record<string, AnyPgColumn>;
  /** text[] columns of tags. */
  lists?: Record<string, AnyPgColumn>;
  where?: SQL;
};

const SOURCES: Source[] = [
  { kind: "automation", table: workflows, id: workflows.id, name: workflows.name, subAccountId: workflows.subAccountId, json: { trigger: workflows.trigger, steps: workflows.steps, exitOn: workflows.exitOn } },
  { kind: "smart_list", table: contactSmartLists, id: contactSmartLists.id, name: contactSmartLists.name, subAccountId: contactSmartLists.subAccountId, json: { filter: contactSmartLists.filter } },
  // Sent broadcasts are history; only ones that haven't gone out yet are changed.
  { kind: "broadcast", table: broadcasts, id: broadcasts.id, name: broadcasts.name, subAccountId: broadcasts.subAccountId, json: { audience: broadcasts.audience }, where: inArray(broadcasts.status, ["draft", "scheduled"]) },
  { kind: "form", table: forms, id: forms.id, name: forms.name, subAccountId: forms.subAccountId, json: { fields: forms.fields, settings: forms.settings } },
  { kind: "calendar", table: calendars, id: calendars.id, name: calendars.name, subAccountId: calendars.subAccountId, lists: { tags: calendars.tags, blockedTags: calendars.blockedTags } },
  { kind: "product", table: products, id: products.id, name: products.name, subAccountId: products.subAccountId, lists: { tags: products.tags } },
  { kind: "webinar", table: webinars, id: webinars.id, name: webinars.title, subAccountId: webinars.subAccountId, lists: { tags: webinars.tags } },
];

type Row = { id: string; name: string } & Record<string, unknown>;

async function sourceRows(tx: UserTx, subAccountId: string, s: Source, tag: string): Promise<Row[]> {
  const cols = { ...s.json, ...s.lists };
  // A cheap first cut in the database (the tag's text appears somewhere), then the exact check here.
  const needle = JSON.stringify(tag.trim().toLowerCase()).slice(1, -1);
  const text = sql.join(Object.values(cols).map((c) => sql`coalesce(${c}::text, '')`), sql` || ' ' || `);
  const rows = (await tx
    .select({ id: s.id, name: s.name, ...cols })
    .from(s.table)
    .where(and(eq(s.subAccountId, subAccountId), s.where, sql`position(${needle} in lower(${text})) > 0`))) as Row[];
  return rows.filter((r) =>
    Object.keys(cols).some((k) => (s.lists && k in s.lists ? ((r[k] as string[] | null) ?? []).some((t) => same(t, tag)) : usesTag(r[k], tag))),
  );
}

/** Where the tag is used besides contacts: automations, smart lists, unsent broadcasts, forms, calendars, products and webinars. */
export async function tagUses(tx: UserTx, subAccountId: string, tag: string): Promise<TagUse[]> {
  const t = tagNameInput.parse(tag);
  const out: TagUse[] = [];
  for (const s of SOURCES) for (const r of await sourceRows(tx, subAccountId, s, t)) out.push({ kind: s.kind, id: r.id, name: r.name });
  return out;
}

/** Runs `fn` without "tag added" / "tag removed" automations firing for the contacts it changes. */
async function quietly<T>(tx: UserTx, fn: () => Promise<T>): Promise<T> {
  await tx.execute(sql`select set_config('app.merging', 'on', true)`);
  const out = await fn(); // On an error the whole transaction (and this setting) is rolled back.
  await tx.execute(sql`select set_config('app.merging', '', true)`);
  return out;
}

const hasTag = (t: string) => sql`exists (select 1 from unnest(${contacts.tags}) x where lower(x) = lower(${t}))`;

/**
 * Renames a tag on every contact and wherever it's used (automations, smart lists, unsent broadcasts, forms,
 * calendars, products, webinars). Renaming into a tag that already exists merges the two. Only the case can change
 * too ("vip" → "VIP").
 */
export async function renameTag(tx: UserTx, subAccountId: string, from: string, to: string): Promise<{ contacts: number; uses: number }> {
  const f = tagNameInput.parse(from);
  const n = tagNameInput.parse(to);
  if (f === n) return { contacts: 0, uses: 0 };
  const changed = await quietly(tx, () =>
    tx
      .update(contacts)
      .set({
        tags: sql`array(
          select t from (
            select t, ord, row_number() over (partition by lower(t) order by ord) as rn
            from (select case when lower(x) = lower(${f}) then ${n}::text else x end as t, ord
                  from unnest(${contacts.tags}) with ordinality as u(x, ord)) renamed
          ) d where rn = 1 order by ord)`,
      })
      .where(and(eq(contacts.subAccountId, subAccountId), hasTag(f)))
      .returning({ id: contacts.id }),
  );
  // The tag list: the old name becomes the new one (merged into it when that one is listed too).
  const [target] = await tx.select({ id: contactTags.id }).from(contactTags).where(and(eq(contactTags.subAccountId, subAccountId), sql`lower(${contactTags.name}) = lower(${n})`));
  const listed = await tx.select({ id: contactTags.id }).from(contactTags).where(and(eq(contactTags.subAccountId, subAccountId), sql`lower(${contactTags.name}) = lower(${f})`));
  for (const r of listed) {
    if (target && target.id !== r.id) await tx.delete(contactTags).where(eq(contactTags.id, r.id));
    else await tx.update(contactTags).set({ name: n }).where(eq(contactTags.id, r.id));
  }
  let uses = 0;
  for (const s of SOURCES) {
    for (const r of await sourceRows(tx, subAccountId, s, f)) {
      const patch: Record<string, unknown> = {};
      for (const k of Object.keys(s.json ?? {})) patch[k] = renameInJson(r[k], f, n);
      for (const k of Object.keys(s.lists ?? {})) patch[k] = renameInList((r[k] as string[] | null) ?? [], f, n);
      const done = await tx.update(s.table).set(patch as never).where(eq(s.id, r.id)).returning({ id: s.id });
      uses += done.length;
    }
  }
  return { contacts: changed.length, uses };
}

/** Takes the tag off every contact. What else uses it (see tagUses) is left as it is. */
export async function deleteTag(tx: UserTx, subAccountId: string, tag: string): Promise<number> {
  const t = tagNameInput.parse(tag);
  const rows = await quietly(tx, () =>
    tx
      .update(contacts)
      .set({ tags: sql`array(select x from unnest(${contacts.tags}) x where lower(x) <> lower(${t}))` })
      .where(and(eq(contacts.subAccountId, subAccountId), hasTag(t)))
      .returning({ id: contacts.id }),
  );
  const listed = await tx
    .delete(contactTags)
    .where(and(eq(contactTags.subAccountId, subAccountId), sql`lower(${contactTags.name}) = lower(${t})`))
    .returning({ id: contactTags.id });
  if (!rows.length && !listed.length) throw new UserFacingError(`There's no tag “${t}”.`);
  return rows.length;
}

/**
 * Adds a tag to the account's tag list before any contact has it (Contacts › Tags › New tag; MCP create_tag). A tag
 * that already exists, listed or on a contact (any case), is returned as it is with `created: false`.
 */
export async function createTag(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  name: string,
): Promise<{ tag: string; created: boolean }> {
  const t = tagNameInput.parse(name);
  const [listed] = await tx
    .select({ name: contactTags.name })
    .from(contactTags)
    .where(and(eq(contactTags.subAccountId, scope.subAccountId), sql`lower(${contactTags.name}) = lower(${t})`));
  if (listed) return { tag: listed.name, created: false };
  const [onContact] = await tx.execute<{ tag: string }>(sql`
    select x as tag from ${contacts} c, unnest(c.tags) x
    where c.sub_account_id = ${scope.subAccountId} and lower(x) = lower(${t}) limit 1`);
  if (onContact) return { tag: onContact.tag, created: false };
  const [row] = await tx
    .insert(contactTags)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: t, createdBy: scope.userId })
    .onConflictDoNothing()
    .returning({ name: contactTags.name });
  return { tag: row?.name ?? t, created: Boolean(row) };
}
