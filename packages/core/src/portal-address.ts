import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { PORTAL_SLUG } from "./public-cache";

// The member portal's address (docs/COURSES.md "Portal address", Courses & Community Phase 4b).

/** Joins app.portal_address's answer (a full address, or a path for the app's own address) to the app's address. */
function portalAddress(address: string | null | undefined, subAccountId: string, appOrigin: string) {
  const origin = appOrigin.replace(/\/+$/, "");
  if (!address) return `${origin}/learn/${subAccountId}`;
  return address.startsWith("/") ? `${origin}${address}` : address.replace(/\/+$/, "");
}

/**
 * The member portal's address, for every link to it (docs/COURSES.md "Portal address"): the account's live portal domain
 * (the portal at its root), else a live site domain with /learn/<slug>, else the agency's own live app domain with
 * /learn/<slug>, else `appOrigin` (the app's address) with /learn/<slug>. <slug> is the account's id while it has none.
 * Read as the team member (Courses or Community); falls back to `appOrigin`/learn/<account> when that read is refused.
 */
export async function portalUrl(tx: UserTx, subAccountId: string, appOrigin: string): Promise<string> {
  try {
    // A savepoint, so a refused read never spoils the caller's transaction.
    const [r] = await tx.transaction(async (sp) => (await sp.execute(sql`select app.portal_address(${subAccountId}::uuid) as a`)) as unknown as { a: string | null }[]);
    return portalAddress(r?.a, subAccountId, appOrigin);
  } catch {
    return portalAddress(null, subAccountId, appOrigin);
  }
}

/** The same for the server's own sends (run withService): sign-in links, reply and chat notices, event reminders. */
export async function memberPortalUrl(tx: UserTx, subAccountId: string, appOrigin: string): Promise<string> {
  const [r] = await tx.execute<{ a: string | null }>(sql`select app.portal_address_of(${subAccountId}::uuid) as a`);
  return portalAddress(r?.a, subAccountId, appOrigin);
}

/** The account's portal address name (its /learn/<slug>), or null. Read as the team member (RLS). */
export async function portalSlug(tx: UserTx, subAccountId: string): Promise<string | null> {
  const [r] = (await tx.execute(sql`select slug from public.portal_settings where sub_account_id = ${subAccountId}`)) as unknown as { slug: string | null }[];
  return r?.slug ?? null;
}

/** A suggested portal address name from the account's name ("Smile Dental Care" → "smile-dental-care"). */
export function suggestPortalSlug(name: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "");
  return s.length >= 3 ? s : `${s || "portal"}-club`.slice(0, 32);
}

/**
 * Sets (or with "" clears) the account's portal address name: /learn/<slug> instead of its id. Account admins with
 * Courses or Community (RLS). Answers the slugs whose cached routes to purge: the old one and the new one.
 */
export async function setPortalSlug(tx: UserTx, scope: { agencyId: string; subAccountId: string }, input: string): Promise<{ slug: string | null; old: string | null }> {
  const slug = input.trim().toLowerCase() || null;
  if (slug && !PORTAL_SLUG.test(slug)) throw new UserFacingError("Use 3–32 lowercase letters, numbers and hyphens, starting and ending with a letter or number.");
  const old = await portalSlug(tx, scope.subAccountId);
  try {
    const rows = (await tx.execute(sql`
      insert into public.portal_settings (agency_id, sub_account_id, slug) values (${scope.agencyId}, ${scope.subAccountId}, ${slug})
      on conflict (sub_account_id) do update set slug = excluded.slug
      returning slug`)) as unknown as { slug: string | null }[];
    if (!rows.length) throw new UserFacingError("Only account admins can change the portal address.");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (isUniqueViolation(error)) throw new UserFacingError("That address is taken. Try another one.");
    if (isPermissionDenied(error)) throw new UserFacingError("Only account admins can change the portal address.");
    throw error;
  }
  return { slug, old };
}

/** Which account a /learn/<slug or id> address belongs to, and its slug (run withAnon: public, as visiting it). */
export async function portalRoute(tx: UserTx, key: string): Promise<{ subAccountId: string; slug: string | null } | null> {
  const [r] = await tx.execute<{ sub_account_id: string; slug: string | null }>(sql`select * from app.portal_route(${key})`);
  return r ? { subAccountId: r.sub_account_id, slug: r.slug } : null;
}
