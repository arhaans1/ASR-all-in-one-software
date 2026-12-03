import { contacts, contactSmartLists, type UserTx } from "@asr/db";
import { and, asc, count, eq } from "drizzle-orm";
import { z } from "zod";
import { cleanFilter, isEmptyFilter, type ContactFilter } from "./contact-filter";
import { contactWhere } from "./contacts";
import { isUniqueViolation, UserFacingError } from "./errors";

/**
 * Smart lists (docs/CONTACTS.md): saved contact filters shared by the client account's team. Members are
 * worked out when the list is opened, so contacts join and leave as they change.
 */
export const MAX_SMART_LISTS = 50;
const nameInput = z.string().trim().min(1, "Give the list a name").max(80, "Keep the name under 80 characters");

export type SmartList = { id: string; name: string; filter: ContactFilter; count: number };

/** The account's smart lists in order, each with how many contacts match now. */
export async function listSmartLists(tx: UserTx, subAccountId: string, opts: { counts?: boolean } = {}): Promise<SmartList[]> {
  const rows = await tx
    .select({ id: contactSmartLists.id, name: contactSmartLists.name, filter: contactSmartLists.filter })
    .from(contactSmartLists)
    .where(eq(contactSmartLists.subAccountId, subAccountId))
    .orderBy(asc(contactSmartLists.position), asc(contactSmartLists.createdAt))
    .limit(MAX_SMART_LISTS);
  const out: SmartList[] = [];
  for (const r of rows) {
    const filter = cleanFilter(r.filter);
    let n = 0;
    if (opts.counts !== false) {
      const [c] = await tx.select({ n: count() }).from(contacts).where(contactWhere(subAccountId, filter));
      n = c?.n ?? 0;
    }
    out.push({ id: r.id, name: r.name, filter, count: n });
  }
  return out;
}

export async function getSmartList(tx: UserTx, subAccountId: string, id: string): Promise<SmartList | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [r] = await tx.select().from(contactSmartLists).where(and(eq(contactSmartLists.subAccountId, subAccountId), eq(contactSmartLists.id, id)));
  return r ? { id: r.id, name: r.name, filter: cleanFilter(r.filter), count: 0 } : null;
}

const denied = (error: unknown) => (error as { cause?: { code?: string } }).cause?.code === "42501";

export async function createSmartList(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, name: string, filter: unknown): Promise<string> {
  const f = cleanFilter(filter);
  if (isEmptyFilter(f)) throw new UserFacingError("Add a search or filter first.");
  const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(contactSmartLists).where(eq(contactSmartLists.subAccountId, scope.subAccountId));
  if (n >= MAX_SMART_LISTS) throw new UserFacingError(`An account can have up to ${MAX_SMART_LISTS} smart lists.`);
  try {
    const [row] = await tx
      .insert(contactSmartLists)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: nameInput.parse(name), filter: f, position: n, createdBy: scope.userId })
      .returning({ id: contactSmartLists.id });
    return row!.id;
  } catch (error) {
    if (denied(error)) throw new UserFacingError("You need \"Edit contacts\" to save smart lists.");
    if (isUniqueViolation(error)) throw new UserFacingError("There's already a list with that name.");
    throw error;
  }
}

/** Renames a list and/or replaces its filters. */
export async function updateSmartList(tx: UserTx, subAccountId: string, id: string, input: { name?: string; filter?: unknown }) {
  const set: { name?: string; filter?: ContactFilter } = {};
  if (input.name !== undefined) set.name = nameInput.parse(input.name);
  if (input.filter !== undefined) {
    const f = cleanFilter(input.filter);
    if (isEmptyFilter(f)) throw new UserFacingError("Add a search or filter first.");
    set.filter = f;
  }
  if (!Object.keys(set).length) return;
  const rows = await tx
    .update(contactSmartLists)
    .set(set)
    .where(and(eq(contactSmartLists.subAccountId, subAccountId), eq(contactSmartLists.id, id)))
    .returning({ id: contactSmartLists.id })
    .catch((error) => {
      if (denied(error)) throw new UserFacingError("You need \"Edit contacts\" to change smart lists.");
      throw error;
    });
  if (!rows.length) throw new UserFacingError("You can't change this list.");
}

export async function deleteSmartList(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx
    .delete(contactSmartLists)
    .where(and(eq(contactSmartLists.subAccountId, subAccountId), eq(contactSmartLists.id, id)))
    .returning({ id: contactSmartLists.id });
  if (!rows.length) throw new UserFacingError("You can't delete this list.");
}

/** Moves a list one place up or down. */
export async function moveSmartList(tx: UserTx, subAccountId: string, id: string, direction: "up" | "down") {
  const lists = await listSmartLists(tx, subAccountId, { counts: false });
  const i = lists.findIndex((l) => l.id === id);
  const j = direction === "up" ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= lists.length) return;
  [lists[i], lists[j]] = [lists[j]!, lists[i]!];
  for (const [pos, l] of lists.entries()) {
    await tx.update(contactSmartLists).set({ position: pos }).where(and(eq(contactSmartLists.subAccountId, subAccountId), eq(contactSmartLists.id, l.id)));
  }
}

