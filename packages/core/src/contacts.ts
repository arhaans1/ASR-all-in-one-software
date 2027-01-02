import { contactEmails, contactNotes, contacts, customObjectRecordContacts, customObjectRecords, opportunities, profiles, type UserTx } from "@asr/db";
import { and, count, eq, getTableColumns, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { addContactEmail, assertContactFree, contactOwners, duplicateContactMessage } from "./contact-identity";
import { isPermissionDenied, UserFacingError } from "./errors";
import { DEFAULT_CONTACT_SORT, type ContactSort } from "./contact-columns";
import { isLifecycleStage, type ContactLifecycle, type LifecycleStage } from "./contact-lifecycle";
import { cleanFilter, dateCompareKind, isNumberValue, type ContactFilter } from "./contact-filter";
import { assertWithinLimit } from "./plans";
import { normalizeStoredPhone } from "./phone";
import { typedPhoneError } from "./phone-typed";
import { dateFilterWhere } from "./report-window";
import { descNullsLast } from "./sql-order";

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullish();

export const contactInput = z
  .object({
    firstName: optionalText(100),
    lastName: optionalText(100),
    email: z
      .string()
      .trim()
      .toLowerCase()
      .transform((v) => (v === "" ? null : v))
      .pipe(z.email("Enter a valid email").nullable())
      .nullish(),
    // The database saves it as +<country code><number>, read as the account's country (app.contact_identity).
    phone: optionalText(30),
    companyName: optionalText(200),
    source: optionalText(100),
    tags: z.array(z.string().trim().min(1).max(50)).max(50).default([]),
  })
  .refine((c) => c.firstName || c.lastName || c.email || c.phone, {
    message: "Add at least a name, email or phone",
  });

export type ContactInput = z.input<typeof contactInput>;

/** Turns free text into a prefix full-text query: "asha pat" → asha:* & pat:* */
export function toPrefixQuery(q: string): string | null {
  const words = q.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (words.length === 0) return null;
  return words.slice(0, 8).map((w) => `${w.toLowerCase()}:*`).join(" & ");
}

/** The list's filters (contact-filter.ts) plus the old single-tag filter from the address (`tag=`). */
export type ContactQuery = ContactFilter & { tag?: string };

function fieldValue(key: string): SQL {
  switch (key) {
    case "first_name":
      return sql`${contacts.firstName}`;
    case "last_name":
      return sql`${contacts.lastName}`;
    case "email":
      return sql`${contacts.email}`;
    case "phone":
      return sql`${contacts.phone}`;
    case "company_name":
      return sql`${contacts.companyName}`;
    case "source":
      return sql`${contacts.source}`;
    case "lead_score":
      return sql`(${contacts.leadScore})::text`;
    default:
      return sql`(${contacts.customFields} ->> ${key})`;
  }
}

/**
 * Before / after on stored ISO values ("2026-12-31", "2026-12-31T14:30", "14:30"), which sort as text. The
 * stored value is cut to the length of the one asked for, so "after 5 Dec" leaves out times on 5 Dec, and
 * values that aren't in that shape (or an asked value that isn't a date or time) match nothing.
 */
function dateCompare(v: SQL, op: "before" | "after", value: string): SQL {
  const kind = dateCompareKind(value);
  if (!kind) return sql`false`;
  const len = kind === "date" ? 10 : kind === "datetime" ? 16 : 5;
  const shape = kind === "time" ? "^\\d{2}:\\d{2}" : "^\\d{4}-\\d{2}-\\d{2}";
  const cut = sql`left(btrim(${v}), ${len}::int)`;
  return sql`(btrim(${v}) ~ ${shape} and ${cut} ${op === "before" ? sql`<` : sql`>`} ${value.trim()})`;
}

/** More / less than on numbers and amounts; values that aren't numbers match nothing. */
function numberCompare(v: SQL, op: "gt" | "lt", value: string): SQL {
  if (!isNumberValue(value)) return sql`false`;
  return sql`(btrim(${v}) ~ '^-?\\d+(\\.\\d+)?$' and btrim(${v})::numeric ${op === "gt" ? sql`>` : sql`<`} ${value.trim()}::numeric)`;
}

const likeEscape = (v: string) => `%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function contactWhere(subAccountId: string, input: ContactQuery): SQL {
  const opts: ContactQuery = { ...cleanFilter(input), ...(input.tag?.trim() ? { tag: input.tag.trim() } : {}) };
  const filters: SQL[] = [eq(contacts.subAccountId, subAccountId)];
  const q = opts.q?.trim();
  if (q) {
    const tsq = toPrefixQuery(q);
    const like = likeEscape(q);
    filters.push(
      sql`(${tsq ? sql`${contacts.search} @@ to_tsquery('simple', ${tsq}) or ` : sql``}${contacts.email} ilike ${like} or ${contacts.phone} ilike ${like}
        or ${contacts.id} in (select ce.contact_id from ${contactEmails} ce where ce.sub_account_id = ${subAccountId} and ce.email ilike ${like}))`,
    );
  }
  // Tags match ignoring case, as automations ("has the tag") and broadcasts do.
  const all = [...(opts.tagsAll ?? []), ...(opts.tag ? [opts.tag] : [])];
  if (all.length) filters.push(sql`${lowered(textArray(all))} <@ ${lowered(contacts.tags)}`);
  if (opts.tagsAny?.length) filters.push(sql`${lowered(contacts.tags)} && ${lowered(textArray(opts.tagsAny))}`);
  if (opts.tagsNone?.length) filters.push(sql`not (${lowered(contacts.tags)} && ${lowered(textArray(opts.tagsNone))})`);
  if (opts.source) filters.push(sql`lower(${contacts.source}) = lower(${opts.source})`);
  // When it was added, in the account's own days: a preset, and / or from and to (each its own limit).
  if (opts.createdPreset) filters.push(...dateFilterWhere(subAccountId, contacts.createdAt, { range: opts.createdPreset }));
  if (opts.createdFrom) filters.push(...dateFilterWhere(subAccountId, contacts.createdAt, { from: opts.createdFrom }));
  if (opts.createdTo) filters.push(...dateFilterWhere(subAccountId, contacts.createdAt, { to: opts.createdTo }));
  if (opts.createdWithinDays) filters.push(sql`${contacts.createdAt} >= now() - make_interval(days => ${opts.createdWithinDays}::int)`);
  for (const h of opts.has ?? []) filters.push(sql`coalesce(btrim(${h === "email" ? contacts.email : contacts.phone}), '') <> ''`);
  for (const m of opts.missing ?? []) filters.push(sql`coalesce(btrim(${m === "email" ? contacts.email : contacts.phone}), '') = ''`);
  if (opts.emailable) filters.push(sql`(coalesce(btrim(${contacts.email}), '') <> '' and ${contacts.unsubscribedAt} is null and ${contacts.emailStatus} = 'ok' and not ('email' = any(${contacts.dndChannels})))`);
  if (opts.dnd?.length) filters.push(sql`${contacts.dndChannels} && ${textArray(opts.dnd)}`);
  if (opts.owner === "none") filters.push(sql`${contacts.ownerUserId} is null`);
  else if (opts.owner) filters.push(eq(contacts.ownerUserId, opts.owner));
  // Lifecycle stage comes from payments and deals whatever the person's own modules (app.contact_stage, migration 1251).
  if (opts.stages?.length) filters.push(sql`app.contact_stage(${contacts.subAccountId}, ${contacts.id}) = any(${textArray(opts.stages)})`);
  if (opts.deal) {
    // Deals the person can see (row-level security): without the Opportunities module, "has a deal" matches no one.
    const d = opts.deal;
    const conds: SQL[] = [sql`o.contact_id = ${contacts.id}`];
    if (d.pipelineId) conds.push(sql`o.pipeline_id = ${d.pipelineId}`);
    if (d.stageId) conds.push(sql`o.stage_id = ${d.stageId}`);
    if (d.status) conds.push(sql`o.status = ${d.status}`);
    const exists = sql`exists (select 1 from ${opportunities} o where ${sql.join(conds, sql` and `)})`;
    filters.push(d.none ? sql`not ${exists}` : exists);
  }
  if (opts.record) {
    // Records the person can see (row-level security: Contacts module); a field condition needs both key and value.
    const r = opts.record;
    const conds: SQL[] = [sql`l.contact_id = ${contacts.id}`, sql`cr.object_id = ${r.objectId}`];
    if (r.key && r.value) {
      if (r.key === "$name") conds.push(sql`lower(btrim(cr.name)) = lower(${r.value})`);
      else
        conds.push(sql`(lower(btrim(cr.values ->> ${r.key})) = lower(${r.value}) or (jsonb_typeof(cr.values -> ${r.key}) = 'array'
          and exists (select 1 from jsonb_array_elements_text(cr.values -> ${r.key}) e where lower(e) = lower(${r.value}))))`);
    }
    const exists = sql`exists (select 1 from ${customObjectRecordContacts} l join ${customObjectRecords} cr on cr.id = l.record_id where ${sql.join(conds, sql` and `)})`;
    filters.push(r.none ? sql`not ${exists}` : exists);
  }
  for (const c of opts.fields ?? []) {
    const v = fieldValue(c.key);
    if (c.op === "empty") filters.push(sql`coalesce(btrim(${v}), '') = ''`);
    else if (c.op === "not_empty") filters.push(sql`coalesce(btrim(${v}), '') <> ''`);
    else if (c.op === "is") filters.push(sql`lower(btrim(${v})) = lower(${c.value})`);
    else if (c.op === "is_not") filters.push(sql`coalesce(lower(btrim(${v})), '') <> lower(${c.value})`);
    else if (c.op === "before" || c.op === "after") filters.push(dateCompare(v, c.op, c.value));
    else if (c.op === "gt" || c.op === "lt") filters.push(numberCompare(v, c.op, c.value));
    else filters.push(sql`${v} ilike ${likeEscape(c.value)}`);
  }
  return and(...filters)!;
}

/** What each sortable column orders by (docs/CONTACTS.md "Sort"): text ignoring case, blanks last either way. */
function sortExpression(key: ContactSort["key"]): SQL {
  switch (key) {
    case "name":
      return sql`nullif(lower(btrim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName}))), '')`;
    case "email":
      return sql`nullif(lower(${contacts.email}), '')`;
    case "phone":
      return sql`nullif(${contacts.phone}, '')`;
    case "company":
      return sql`nullif(lower(btrim(${contacts.companyName})), '')`;
    case "source":
      return sql`nullif(lower(btrim(${contacts.source})), '')`;
    case "owner":
      return sql`(select lower(coalesce(nullif(btrim(p.full_name), ''), p.email)) from ${profiles} p where p.id = ${contacts.ownerUserId})`;
    case "lead_score":
      return sql`${contacts.leadScore}`;
    case "updated":
      return sql`${contacts.updatedAt}`;
    case "added":
      return sql`${contacts.createdAt}`;
  }
}

export async function listContacts(
  tx: UserTx,
  subAccountId: string,
  opts: ContactQuery & { limit?: number; offset?: number; sort?: ContactSort } = {},
) {
  const limit = Math.min(opts.limit ?? 50, 500);
  const offset = Math.max(opts.offset ?? 0, 0);
  const where = contactWhere(subAccountId, opts);
  const rows = await tx.select().from(contacts).where(where).orderBy(...contactOrder(opts.sort)).limit(limit).offset(offset);
  const [total] = await tx.select({ n: count() }).from(contacts).where(where);
  return { rows, total: total?.n ?? 0, limit, offset };
}

function contactOrder(sort: ContactSort = DEFAULT_CONTACT_SORT) {
  return sort.key === "added" && sort.desc
    ? [descNullsLast(contacts.createdAt)]
    : // Ties (and blanks, which always come last) keep the newest first, then the id, so pages don't overlap.
      [sql`${sortExpression(sort.key)} ${sql.raw(sort.desc ? "desc" : "asc")} nulls last`, descNullsLast(contacts.createdAt), sql`${contacts.id}`];
}

/**
 * One page of the contacts list as ids only, in the list's order (no count): the contact page's previous / next
 * arrows use it when they step past the page the list showed (docs/CONTACTS.md "Contact page").
 */
export async function contactIdsPage(
  tx: UserTx,
  subAccountId: string,
  opts: ContactQuery & { limit?: number; offset?: number; sort?: ContactSort } = {},
): Promise<string[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
  const offset = Math.max(opts.offset ?? 0, 0);
  const rows = await tx.select({ id: contacts.id }).from(contacts).where(contactWhere(subAccountId, opts)).orderBy(...contactOrder(opts.sort)).limit(limit).offset(offset);
  return rows.map((r) => r.id);
}

/**
 * The newest contacts for a picker (same rows and order as listContacts with this limit), with only the
 * name fields and no total count, which would check every contact against RLS a second time.
 */
export async function contactPickList(tx: UserTx, subAccountId: string, limit = 500) {
  return tx
    .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email, phone: contacts.phone })
    .from(contacts)
    .where(contactWhere(subAccountId, {}))
    .orderBy(descNullsLast(contacts.createdAt))
    .limit(Math.min(limit, 500));
}

/** The newest contact (the same row as listContacts with limit 1), without the total count. */
export async function newestContact(tx: UserTx, subAccountId: string) {
  const [row] = await tx.select().from(contacts).where(contactWhere(subAccountId, {})).orderBy(descNullsLast(contacts.createdAt)).limit(1);
  return row ?? null;
}

/** Every tag used in the sub-account, with how many contacts have it. */
export async function listTags(tx: UserTx, subAccountId: string): Promise<{ tag: string; count: number }[]> {
  const rows = await tx.execute<{ tag: string; count: number }>(sql`
    with used as (
      select t.tag, count(*)::int as count
      from ${contacts} c, unnest(c.tags) as t(tag)
      where c.sub_account_id = ${subAccountId}
      group by t.tag
    )
    select tag, count from used
    union all
    -- Tags made ahead of time (contact_tags) that no contact has yet.
    select ct.name, 0 from contact_tags ct
    where ct.sub_account_id = ${subAccountId} and not exists (select 1 from used where lower(used.tag) = lower(ct.name))
    order by 1`);
  return [...rows];
}

/** Each contact's lifecycle stage (contacts the person can't see are left out), for the list's column and MCP. */
export async function contactStages(tx: UserTx, subAccountId: string, contactIds: string[]): Promise<Map<string, LifecycleStage>> {
  const ids = [...new Set(contactIds)].slice(0, 500);
  if (!ids.length) return new Map();
  const rows = await tx.execute<{ id: string; stage: string | null }>(
    sql`select x.id, app.contact_stage(${subAccountId}, x.id) as stage from unnest(${sql`array[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]`}) as x(id)`,
  );
  const out = new Map<string, LifecycleStage>();
  for (const r of rows) if (isLifecycleStage(r.stage)) out.set(r.id, r.stage);
  return out;
}

/** A contact's lifecycle stage and why, for the contact page's stage pill (null when the person can't see the contact). */
export async function contactLifecycle(tx: UserTx, contactId: string): Promise<ContactLifecycle | null> {
  const [r] = await tx.execute<{ stage: string; basis: string | null; basis_at: string | Date | null; amount: string | number | null; currency: string | null; label: string | null }>(
    sql`select stage, basis, basis_at, amount, currency, label from app.contact_lifecycle(${contactId})`,
  );
  if (!r || !isLifecycleStage(r.stage)) return null;
  return {
    stage: r.stage,
    basis: (r.basis as ContactLifecycle["basis"]) ?? null,
    basisAt: r.basis_at ? new Date(r.basis_at) : null,
    amount: r.amount === null ? null : Number(r.amount),
    currency: r.currency,
    label: r.label,
  };
}

export async function getContact(tx: UserTx, subAccountId: string, contactId: string) {
  const [row] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)));
  return row ?? null;
}

/** A Postgres text[] built from a JS list (the sql template would otherwise spread it into separate values). */
export function textArray(items: string[]): SQL {
  return items.length ? sql`array[${sql.join(items.map((i) => sql`${i}`), sql`, `)}]::text[]` : sql`'{}'::text[]`;
}

/** A text array with every item lower-cased (tags compare ignoring case). */
const lowered = (arr: SQL | typeof contacts.tags) => sql`array(select lower(x) from unnest(${arr}) x)`;
/** The contact has this tag, ignoring case. */
const hasTag = (t: string) => sql`exists (select 1 from unnest(${contacts.tags}) x where lower(x) = lower(${t}))`;

export type CustomFieldChanges = { set: Record<string, unknown>; clear: string[] };

const mergeCustom = (changes?: CustomFieldChanges) =>
  changes
    ? sql`(${contacts.customFields} - ${textArray(changes.clear)}) || ${JSON.stringify(changes.set)}::jsonb`
    : undefined;

/** Refuses a typed phone number that can't be one ("xyzphone"). Imports aren't checked: a bad cell shouldn't drop the row. */
function checkTypedPhone(phone: string | null | undefined) {
  const wrong = typedPhoneError(phone);
  if (wrong) throw new UserFacingError(wrong);
}

export async function createContact(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: ContactInput,
  custom?: CustomFieldChanges,
) {
  const data = contactInput.parse(input);
  checkTypedPhone(input.phone);
  await assertWithinLimit(tx, scope.agencyId, "contacts");
  // The same number in another format counts too (DuplicateContactError names the contact).
  await assertContactFree(tx, scope.subAccountId, { phone: data.phone, email: data.email });
  try {
    const [row] = await tx
      .insert(contacts)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        ownerUserId: scope.userId,
        ...data,
        customFields: custom?.set ?? {},
      })
      .returning();
    return row!;
  } catch (error) {
    const taken = duplicateContactMessage(error);
    if (taken) throw new UserFacingError(taken);
    throw error;
  }
}

/** The number and email that differ from the ones the contact has. */
const changedIdentity = (current: { phone: string | null; email: string | null }, next: { phone?: string | null; email?: string | null }) => ({
  phone: next.phone && next.phone !== current.phone ? next.phone : null,
  email: next.email && next.email !== current.email?.toLowerCase() ? next.email : null,
});

/**
 * "Merge" in Add contact (docs/CONTACTS.md "One number, one contact"): the details typed for someone who is already a contact go
 * onto that contact. What it has stays; blanks are filled in, tags added, and a different email becomes another email.
 */
export async function addToContact(tx: UserTx, scope: { agencyId: string; subAccountId: string }, contactId: string, input: ContactInput, custom?: CustomFieldChanges) {
  const data = contactInput.parse(input);
  const current = await getContact(tx, scope.subAccountId, contactId);
  if (!current) throw new UserFacingError("This contact no longer exists.");
  const owners = await contactOwners(tx, scope.subAccountId, { phones: [data.phone], emails: [data.email] });
  const other = owners.find((o) => o.contactId !== contactId);
  if (other) throw new UserFacingError(`The ${other.kind === "phone" ? "phone number" : "email"} belongs to ${other.name ?? "another contact"}. Merge the two contacts first (Contacts, Duplicates).`);
  const sameName = !current.firstName || current.firstName.toLowerCase() === data.firstName?.toLowerCase();
  const had = (v: unknown) => v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0);
  const extra = Object.fromEntries(Object.entries(custom?.set ?? {}).filter(([k, v]) => had(v) && !had((current.customFields as Record<string, unknown> | null)?.[k])));
  await tx
    .update(contacts)
    .set({
      firstName: current.firstName ?? data.firstName,
      lastName: current.lastName ?? (sameName ? data.lastName : null),
      email: current.email ?? data.email,
      phone: current.phone ?? data.phone,
      companyName: current.companyName ?? data.companyName,
      source: current.source ?? data.source,
      tags: [...current.tags, ...data.tags.filter((t) => !current.tags.some((x) => x.toLowerCase() === t.toLowerCase()))],
      customFields: mergeCustom({ set: extra, clear: [] }),
    })
    .where(and(eq(contacts.subAccountId, scope.subAccountId), eq(contacts.id, contactId)));
  if (data.email && current.email && current.email.toLowerCase() !== data.email && !owners.some((o) => o.kind === "email")) await addContactEmail(tx, scope, contactId, data.email);
}

export async function updateContact(
  tx: UserTx,
  subAccountId: string,
  contactId: string,
  input: ContactInput,
  custom?: CustomFieldChanges,
) {
  const data = contactInput.parse(input);
  const current = await getContact(tx, subAccountId, contactId);
  if (!current) return null;
  // One saved before these checks stays as it is while other details change.
  if (current.phone !== data.phone) checkTypedPhone(input.phone);
  await assertContactFree(tx, subAccountId, changedIdentity(current, data), contactId);
  try {
    const [row] = await tx
      .update(contacts)
      .set({ ...data, ...(custom ? { customFields: mergeCustom(custom) } : {}) })
      .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)))
      .returning();
    return row ?? null;
  } catch (error) {
    const taken = duplicateContactMessage(error);
    if (taken) throw new UserFacingError(taken);
    throw error;
  }
}

/** The standard fields the contact page saves one at a time (docs/CONTACTS.md "Contact page"). */
export const CONTACT_EDIT_FIELDS = ["firstName", "lastName", "email", "phone", "companyName", "source"] as const;
export type ContactEditField = (typeof CONTACT_EDIT_FIELDS)[number];

/**
 * Saves one standard field (the contact page's auto-save). The rest of the contact is checked with it, so a contact
 * can't be left without a name, email or phone. Returns the value it had before (for Undo) and the saved one.
 */
export async function updateContactField(
  tx: UserTx,
  subAccountId: string,
  contactId: string,
  field: ContactEditField,
  value: string,
): Promise<{ previous: string; value: string } | null> {
  if (!(CONTACT_EDIT_FIELDS as readonly string[]).includes(field)) throw new UserFacingError("That field can't be changed here.");
  const current = await getContact(tx, subAccountId, contactId);
  if (!current) return null;
  if (field === "phone" && value.trim() !== current.phone) checkTypedPhone(value);
  const data = contactInput.parse({
    firstName: current.firstName,
    lastName: current.lastName,
    email: current.email,
    phone: current.phone,
    companyName: current.companyName,
    source: current.source,
    tags: current.tags,
    [field]: value,
  });
  if (field === "phone" || field === "email") await assertContactFree(tx, subAccountId, changedIdentity(current, { [field]: data[field] }), contactId);
  let saved: string | null | undefined;
  try {
    const [row] = await tx
      .update(contacts)
      .set({ [field]: data[field] ?? null })
      .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)))
      .returning();
    saved = row?.[field];
  } catch (error) {
    const taken = duplicateContactMessage(error);
    if (taken) throw new UserFacingError(taken);
    throw error;
  }
  return { previous: current[field] ?? "", value: saved ?? "" };
}

/** Changes only custom fields (a contact page section); standard fields stay as they are. */
export async function updateContactCustomFields(tx: UserTx, subAccountId: string, contactId: string, custom: CustomFieldChanges) {
  const rows = await tx
    .update(contacts)
    .set({ customFields: mergeCustom(custom) })
    .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)))
    .returning({ id: contacts.id });
  return rows.length > 0;
}

export async function deleteContact(tx: UserTx, subAccountId: string, contactId: string) {
  const rows = await tx
    .delete(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)))
    .returning({ id: contacts.id });
  return rows.length > 0;
}

export const noteInput = z.object({ body: z.string().trim().min(1, "Note is empty").max(10_000) });

export async function addNote(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  contactId: string,
  input: z.input<typeof noteInput>,
) {
  const { body } = noteInput.parse(input);
  const [row] = await tx
    .insert(contactNotes)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, contactId, body, authorUserId: scope.userId })
    .returning();
  return row!;
}

export async function listNotes(tx: UserTx, subAccountId: string, contactId: string) {
  return tx
    .select({
      id: contactNotes.id,
      body: contactNotes.body,
      createdAt: contactNotes.createdAt,
      pinnedAt: contactNotes.pinnedAt,
      authorName: profiles.fullName,
      authorEmail: profiles.email,
    })
    .from(contactNotes)
    .leftJoin(profiles, eq(profiles.id, contactNotes.authorUserId))
    .where(and(eq(contactNotes.subAccountId, subAccountId), eq(contactNotes.contactId, contactId)))
    // Pinned notes first (most recently pinned on top), then the rest, newest first.
    .orderBy(sql`${contactNotes.pinnedAt} desc nulls last`, descNullsLast(contactNotes.createdAt));
}

// ── Do not disturb ──────────────────────────────────────────────────────────────────

export const dndInput = z.array(z.enum(["email", "whatsapp"])).max(2);

/**
 * Turn Do not disturb on or off per channel. Nothing is sent to the contact on a channel that's on
 * (manual messages, automations and broadcasts alike). A STOP reply turns it on by itself.
 */
export async function setContactDnd(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  contactId: string,
  channels: z.input<typeof dndInput>,
): Promise<string[]> {
  const next: string[] = [...new Set(dndInput.parse(channels))].sort();
  const before = await getContact(tx, scope.subAccountId, contactId);
  if (!before) throw new UserFacingError("Contact not found.");
  const prev = [...before.dndChannels].sort();
  if (prev.join() === next.join()) return next;
  await tx.update(contacts).set({ dndChannels: next }).where(and(eq(contacts.subAccountId, scope.subAccountId), eq(contacts.id, contactId)));
  const label = (c: string) => (c === "email" ? "email" : "WhatsApp");
  const on = next.filter((c) => !prev.includes(c)).map(label);
  const off = prev.filter((c) => !next.includes(c)).map(label);
  const body = [on.length ? `Do not disturb turned on for ${on.join(" and ")}.` : "", off.length ? `Do not disturb turned off for ${off.join(" and ")}.` : ""].filter(Boolean).join(" ");
  await tx.insert(contactNotes).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, contactId, body, authorUserId: scope.userId });
  return next;
}

/** Sets the lead score by hand (docs/CONTACTS.md "Lead score"); raising it can start "Lead score reached" automations. */
export async function setLeadScore(tx: UserTx, subAccountId: string, contactId: string, score: number): Promise<number> {
  const next = z.coerce.number().int("Use a whole number").min(-1_000_000_000).max(1_000_000_000).parse(score);
  try {
    const rows = await tx
      .update(contacts)
      .set({ leadScore: next })
      .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)))
      .returning({ id: contacts.id });
    if (!rows.length) throw new UserFacingError("Contact not found.");
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only people who can edit contacts can change the lead score.");
    throw error;
  }
  return next;
}

export function contactDisplayName(c: {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
}): string {
  const name = [c.firstName, c.lastName].filter(Boolean).join(" ");
  return name || c.email || c.phone || "Unnamed contact";
}

// ── Bulk actions ────────────────────────────────────────────────────────────────────

/** Bulk actions take up to 5,000 contacts (a page's selection, or every contact matching the filters). */
export const BULK_LIMIT = 5000;
const bulkIds = z.array(z.uuid()).min(1, "Select at least one contact").max(BULK_LIMIT, "Pick up to 5,000 contacts at a time");
const tagName = z.string().trim().min(1, "Enter a tag").max(50, "Tags can be up to 50 characters");

export async function bulkAddTag(tx: UserTx, subAccountId: string, ids: string[], tag: string): Promise<number> {
  const list = bulkIds.parse(ids);
  const t = tagName.parse(tag);
  const rows = await tx
    .update(contacts)
    .set({ tags: sql`array_append(${contacts.tags}, ${t}::text)` })
    // Already tagged in another case ("VIP" vs "vip"): left as it is rather than given a second copy.
    .where(and(eq(contacts.subAccountId, subAccountId), inArray(contacts.id, list), sql`not ${hasTag(t)}`))
    .returning({ id: contacts.id });
  return rows.length;
}

export async function bulkRemoveTag(tx: UserTx, subAccountId: string, ids: string[], tag: string): Promise<number> {
  const list = bulkIds.parse(ids);
  const t = tagName.parse(tag);
  const rows = await tx
    .update(contacts)
    .set({ tags: sql`array(select x from unnest(${contacts.tags}) x where lower(x) <> lower(${t}))` })
    .where(and(eq(contacts.subAccountId, subAccountId), inArray(contacts.id, list), hasTag(t)))
    .returning({ id: contacts.id });
  return rows.length;
}

export async function bulkDeleteContacts(tx: UserTx, subAccountId: string, ids: string[]): Promise<number> {
  const list = bulkIds.parse(ids);
  const rows = await tx
    .delete(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), inArray(contacts.id, list)))
    .returning({ id: contacts.id });
  return rows.length;
}

/** Ids of every contact matching the filters, for "select all matching" (at most BULK_LIMIT, else an error). */
export async function matchingContactIds(tx: UserTx, subAccountId: string, filter: ContactQuery): Promise<string[]> {
  const rows = await tx.select({ id: contacts.id }).from(contacts).where(contactWhere(subAccountId, filter)).orderBy(descNullsLast(contacts.createdAt)).limit(BULK_LIMIT + 1);
  if (rows.length > BULK_LIMIT) throw new UserFacingError("That's more than 5,000 contacts. Narrow the filters and try again.");
  return rows.map((r) => r.id);
}

/** Sets (or clears) the owner of many contacts. The owner must be someone who can open the account. */
export async function bulkSetOwner(tx: UserTx, scope: { agencyId: string; subAccountId: string }, ids: string[], userId: string | null): Promise<number> {
  const list = bulkIds.parse(ids);
  if (userId) {
    const [ok] = await tx.execute<{ ok: boolean }>(sql`select exists (
      select 1 from public.memberships m where m.agency_id = ${scope.agencyId} and m.user_id = ${userId} and m.status = 'active'
        and (m.sub_account_id = ${scope.subAccountId} or m.sub_account_id is null)) as ok`);
    if (!ok?.ok) throw new UserFacingError("Pick someone on this account's team.");
  }
  const rows = await tx
    .update(contacts)
    .set({ ownerUserId: userId })
    .where(and(eq(contacts.subAccountId, scope.subAccountId), inArray(contacts.id, list)))
    .returning({ id: contacts.id });
  return rows.length;
}

/** Starts an active automation for the contacts ("Add to automation"). Returns how many were added. */
export async function bulkEnroll(tx: UserTx, workflowId: string, ids: string[]): Promise<number> {
  const list = bulkIds.parse(ids);
  try {
    const [r] = await tx.execute<{ n: number }>(sql`select app.enroll_contacts_manually(${workflowId}::uuid, ${textArray(list)}::uuid[]) as n`);
    return r?.n ?? 0;
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === "22023") throw new UserFacingError("Turn the automation on first.");
    if (code === "42501") throw new UserFacingError("You can't add contacts to this automation.");
    throw error;
  }
}

/**
 * Turns Do not disturb on or off on some channels for many contacts ("Do not disturb" on the contacts list). Contacts
 * already that way are left alone; each changed one gets a note, like the switch on a contact's page. Returns how many
 * changed.
 */
export async function bulkSetDnd(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  ids: string[],
  channels: z.input<typeof dndInput>,
  on: boolean,
): Promise<number> {
  const list = bulkIds.parse(ids);
  const chans = [...new Set(dndInput.min(1, "Pick email, WhatsApp or both").parse(channels))].sort();
  const arr = textArray(chans);
  // The contacts that change, with their channels before, so each note says what changed for that contact.
  const before = await tx
    .select({ id: contacts.id, dnd: contacts.dndChannels })
    .from(contacts)
    .where(
      and(
        eq(contacts.subAccountId, scope.subAccountId),
        inArray(contacts.id, list),
        on ? sql`not (${contacts.dndChannels} @> ${arr})` : sql`${contacts.dndChannels} && ${arr}`,
      ),
    );
  if (!before.length) return 0;
  let rows: { id: string }[];
  try {
    rows = await tx
      .update(contacts)
      .set({
        dndChannels: on
          ? sql`array(select distinct x from unnest(${contacts.dndChannels} || ${arr}) x order by x)`
          : sql`array(select x from unnest(${contacts.dndChannels}) x where x <> all(${arr}) order by x)`,
      })
      .where(and(eq(contacts.subAccountId, scope.subAccountId), inArray(contacts.id, before.map((b) => b.id))))
      .returning({ id: contacts.id });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only people who can edit contacts can change Do not disturb.");
    throw error;
  }
  const changed = new Set(rows.map((r) => r.id));
  const label = (c: string) => (c === "email" ? "email" : "WhatsApp");
  const notes = before
    .filter((b) => changed.has(b.id))
    .map((b) => {
      const which = chans.filter((c) => (on ? !b.dnd.includes(c) : b.dnd.includes(c))).map(label);
      return { agencyId: scope.agencyId, subAccountId: scope.subAccountId, contactId: b.id, body: `Do not disturb turned ${on ? "on" : "off"} for ${which.join(" and ")}.`, authorUserId: scope.userId };
    });
  if (notes.length) await tx.insert(contactNotes).values(notes);
  return rows.length;
}

/**
 * "Add to pipeline" on the contacts list: a new open deal in a stage for each contact, named after the contact, with a
 * value of 0 and the contact's owner (or the person adding them). Contacts that already have an open deal in that
 * pipeline are skipped. Returns how many deals were added.
 */
export async function bulkAddToPipeline(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  ids: string[],
  stageId: string,
): Promise<number> {
  const list = bulkIds.parse(ids);
  const stage = z.uuid("Pick a stage").parse(stageId);
  try {
    const rows = await tx.execute<{ id: string }>(sql`
      with st as (
        select s.id, s.pipeline_id from public.pipeline_stages s where s.id = ${stage} and s.sub_account_id = ${scope.subAccountId}
      )
      insert into public.opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, owner_user_id)
      select ${scope.agencyId}, ${scope.subAccountId}, st.pipeline_id, st.id, c.id,
        left(coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, c.phone, 'Unnamed contact'), 200),
        coalesce(c.owner_user_id, ${scope.userId}::uuid)
      from st cross join public.contacts c
      where c.sub_account_id = ${scope.subAccountId} and c.id = any(${textArray(list)}::uuid[])
        and not exists (select 1 from public.opportunities o
          where o.contact_id = c.id and o.pipeline_id = st.pipeline_id and o.status = 'open')
      returning id`);
    if (!rows.length) {
      const [found] = await tx.execute<{ ok: boolean }>(sql`select exists (select 1 from public.pipeline_stages where id = ${stage} and sub_account_id = ${scope.subAccountId}) as ok`);
      if (!found?.ok) throw new UserFacingError("That stage isn't in this account. Pick another one.");
    }
    return rows.length;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only people who can add deals can add contacts to a pipeline.");
    throw error;
  }
}

// ── Export ──────────────────────────────────────────────────────────────────────────

export const EXPORT_LIMIT = 50_000;

const exportColumns = {
  ...getTableColumns(contacts),
  otherEmails: sql<string | null>`(select string_agg(ce.email, ', ' order by ce.created_at, ce.email) from ${contactEmails} ce where ce.contact_id = ${contacts.id})`,
};

/** All contacts matching the filter (up to EXPORT_LIMIT), oldest first, for CSV export. */
export async function exportContacts(tx: UserTx, subAccountId: string, filter: ContactQuery = {}) {
  return tx
    .select(exportColumns)
    .from(contacts)
    .where(contactWhere(subAccountId, filter))
    .orderBy(contacts.createdAt)
    .limit(EXPORT_LIMIT);
}

/** The ticked contacts for "Export" on the contacts list (up to BULK_LIMIT), oldest first like the filtered export. */
export async function exportContactsByIds(tx: UserTx, subAccountId: string, ids: string[]) {
  const list = bulkIds.parse(ids);
  return tx
    .select(exportColumns)
    .from(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), inArray(contacts.id, list)))
    .orderBy(contacts.createdAt);
}

/**
 * Builds CSV text (RFC 4180). Cells that a spreadsheet would treat as a formula
 * (starting with = + - @ or a tab) are prefixed with ' so opening the file is safe.
 */
export function toCsv(rows: (string | number | boolean | null | undefined)[][]): string {
  const cell = (v: string | number | boolean | null | undefined) => {
    let s = v === null || v === undefined ? "" : String(v);
    // Phone numbers and plain numbers ("+91 98100 00001", "-12.5") contain no letters, so can't call functions.
    if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?[\d\s().-]+$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(",")).join("\r\n");
}

/**
 * One-off clean-up: contact numbers saved without a country code become +91… (or the given
 * country) when valid. Numbers that already have a +code, or don't parse, are left alone. Runs as
 * the user (RLS). `apply: false` only counts.
 */
export async function normalizeContactPhones(tx: UserTx, subAccountId: string, opts: { apply: boolean; country?: import("./phone").CountryCode }) {
  const rows = await tx
    .select({ id: contacts.id, phone: contacts.phone })
    .from(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), sql`${contacts.phone} is not null and ${contacts.phone} !~ '^[+][0-9]+$'`));
  const read = rows.flatMap((r) => {
    const next = normalizeStoredPhone(r.phone, opts.country);
    return next ? [{ id: r.id, from: r.phone!, to: next }] : [];
  });
  // One that is another contact's number stays as it is: merge the two instead.
  const taken = new Set((await contactOwners(tx, subAccountId, { phones: read.map((c) => c.to) })).filter((o) => read.some((c) => c.to === o.value && c.id !== o.contactId)).map((o) => o.value));
  const seen = new Set<string>();
  const changes = read.filter((c) => !taken.has(c.to) && !seen.has(c.to) && seen.add(c.to));
  if (opts.apply) for (const c of changes) await tx.update(contacts).set({ phone: c.to }).where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, c.id)));
  return { checked: rows.length, changed: changes.length, left: rows.length - changes.length, sample: changes.slice(0, 5) };
}
