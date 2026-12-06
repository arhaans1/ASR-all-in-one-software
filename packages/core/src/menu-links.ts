import { agencyMenuLinks, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * Custom menu links (docs/HIERARCHY.md "Custom menu links"): an agency adds links to its client accounts' sidebars,
 * for every account or only chosen ones, opened in a new tab or inside the app. Agency owners (white_label.manage)
 * manage them; RLS shows a client account's people only the links meant for accounts they can open.
 */

export type MenuLink = { id: string; label: string; url: string; openIn: "new_tab" | "embed"; subAccountIds: string[] | null; position: number };

export const MENU_LINK_LIMIT = 20;

export const menuLinkInput = z.object({
  label: z.string().trim().min(1, "Give the link a name").max(40, "Keep the name to 40 characters"),
  url: z
    .string()
    .trim()
    .max(2000, "That link is too long")
    .regex(/^https:\/\/\S+$/, "Use a full https:// link")
    .refine((v) => {
      try {
        return new URL(v.replace(/\{\{\s*account\.(id|name)\s*\}\}/g, "x")).protocol === "https:";
      } catch {
        return false;
      }
    }, "Use a full https:// link"),
  openIn: z.enum(["new_tab", "embed"]).default("new_tab"),
  /** null: every client account. */
  subAccountIds: z.array(z.string().uuid()).min(1, "Pick at least one client account, or show it in all of them").max(500).nullable(),
});

const DENIED = "Only agency owners can change menu links.";

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(DENIED);
    const code = (error as { cause?: { code?: string }; code?: string }).cause?.code ?? (error as { code?: string }).code;
    if (code === "23514") throw new UserFacingError("Pick client accounts of this agency.");
    throw error;
  }
}

const columns = {
  id: agencyMenuLinks.id,
  label: agencyMenuLinks.label,
  url: agencyMenuLinks.url,
  openIn: agencyMenuLinks.openIn,
  subAccountIds: agencyMenuLinks.subAccountIds,
  position: agencyMenuLinks.position,
};

/** The agency's links in menu order (its team sees all of them). */
export async function listMenuLinks(tx: UserTx, agencyId: string): Promise<MenuLink[]> {
  const rows = await tx.select(columns).from(agencyMenuLinks).where(eq(agencyMenuLinks.agencyId, agencyId)).orderBy(asc(agencyMenuLinks.position), asc(agencyMenuLinks.createdAt));
  return rows as MenuLink[];
}

export async function createMenuLink(tx: UserTx, agencyId: string, input: z.input<typeof menuLinkInput>): Promise<string> {
  const v = menuLinkInput.parse(input);
  return guard(async () => {
    const [count] = await tx.execute<{ n: number; next: number }>(sql`select count(*)::int as n, coalesce(max(position) + 1, 0)::int as next from public.agency_menu_links where agency_id = ${agencyId}`);
    if ((count?.n ?? 0) >= MENU_LINK_LIMIT) throw new UserFacingError(`An agency can have up to ${MENU_LINK_LIMIT} menu links.`);
    const [row] = await tx
      .insert(agencyMenuLinks)
      .values({ agencyId, label: v.label, url: v.url, openIn: v.openIn, subAccountIds: v.subAccountIds, position: count?.next ?? 0 })
      .returning({ id: agencyMenuLinks.id });
    return row!.id;
  });
}

export async function updateMenuLink(tx: UserTx, agencyId: string, linkId: string, input: z.input<typeof menuLinkInput>) {
  const v = menuLinkInput.parse(input);
  await guard(async () => {
    const rows = await tx
      .update(agencyMenuLinks)
      .set({ label: v.label, url: v.url, openIn: v.openIn, subAccountIds: v.subAccountIds })
      .where(and(eq(agencyMenuLinks.id, linkId), eq(agencyMenuLinks.agencyId, agencyId)))
      .returning({ id: agencyMenuLinks.id });
    if (rows.length === 0) throw new UserFacingError(DENIED);
  });
}

export async function deleteMenuLink(tx: UserTx, agencyId: string, linkId: string) {
  await guard(async () => {
    const rows = await tx.delete(agencyMenuLinks).where(and(eq(agencyMenuLinks.id, linkId), eq(agencyMenuLinks.agencyId, agencyId))).returning({ id: agencyMenuLinks.id });
    if (rows.length === 0) throw new UserFacingError(DENIED);
  });
}

/** Moves a link up or down the menu (swaps it with its neighbour). */
export async function moveMenuLink(tx: UserTx, agencyId: string, linkId: string, direction: "up" | "down") {
  const links = await listMenuLinks(tx, agencyId);
  const i = links.findIndex((l) => l.id === linkId);
  const j = direction === "up" ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= links.length) return;
  const order = links.map((l) => l.id);
  [order[i], order[j]] = [order[j]!, order[i]!];
  await guard(async () => {
    for (const [position, id] of order.entries()) {
      const rows = await tx.update(agencyMenuLinks).set({ position }).where(and(eq(agencyMenuLinks.id, id), eq(agencyMenuLinks.agencyId, agencyId))).returning({ id: agencyMenuLinks.id });
      if (rows.length === 0) throw new UserFacingError(DENIED);
    }
  });
}

/** The link's address for one client account: {{account.id}} and {{account.name}} are filled in. */
export function menuLinkUrl(url: string, account: { id: string; name: string }) {
  return url.replace(/\{\{\s*account\.id\s*\}\}/g, account.id).replace(/\{\{\s*account\.name\s*\}\}/g, encodeURIComponent(account.name));
}

/** One link as shown in a client account (only if it's meant for that account), for the "inside the app" page. */
export async function getMenuLinkForAccount(tx: UserTx, subAccountId: string, linkId: string): Promise<MenuLink | null> {
  const [row] = await tx.execute<{ id: string; label: string; url: string; open_in: "new_tab" | "embed"; sub_account_ids: string[] | null; position: number }>(sql`
    select l.id, l.label, l.url, l.open_in, l.sub_account_ids, l.position
    from public.agency_menu_links l join public.sub_accounts s on s.agency_id = l.agency_id
    where l.id = ${linkId} and s.id = ${subAccountId} and (l.sub_account_ids is null or s.id = any(l.sub_account_ids))`);
  return row ? { id: row.id, label: row.label, url: row.url, openIn: row.open_in, subAccountIds: row.sub_account_ids, position: row.position } : null;
}
