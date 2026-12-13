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

/**
 * Where a visitor goes after signing in to the portal (docs/COURSES.md "Share links"): a path inside the portal, like
 * "/c/<course>" or "/groups/<group>", taken from a share link they opened while signed out. Anything else (another site,
 * "//host", the sign-in steps themselves) is dropped: null.
 */
export function safePortalNext(next: unknown): string | null {
  if (typeof next !== "string" || next.length > 300) return null;
  if (!/^\/(?![/\\])[A-Za-z0-9/_-]*(\?[A-Za-z0-9=&_%.-]*)?$/.test(next)) return null;
  if (/^\/(access|google)(\/|$|\?)/.test(next) || next.includes("//")) return null;
  return next;
}

export type PortalShareLink = { kind: "course" | "group" | "event"; id: string; name: string; path: string; note: string | null; startsAt?: string };

/**
 * The links to share from the Courses & Community area (docs/COURSES.md "Share links"): each published course, each live
 * group and each upcoming event in a live community, as paths inside the portal (join them to `portalUrl`). Someone who
 * opens one signed out signs in and lands on it. Read as the team member (RLS: Courses and Community each show their own).
 */
export async function portalShareLinks(tx: UserTx, subAccountId: string): Promise<PortalShareLink[]> {
  const read = async <T>(q: ReturnType<typeof sql>) => {
    try {
      return (await tx.transaction(async (sp) => (await sp.execute(q)) as unknown as T[])) ?? [];
    } catch {
      return [];
    }
  };
  const courses = await read<{ id: string; title: string; bundle: boolean }>(sql`
    select c.id, c.title, exists (select 1 from public.course_bundle_items b where b.bundle_id = c.id) as bundle
    from public.courses c where c.sub_account_id = ${subAccountId} and c.status = 'published' order by c.created_at`);
  const groups = await read<{ id: string; name: string; join_mode: string; course_title: string | null }>(sql`
    select g.id, g.name, g.join_mode, (select co.title from public.courses co where co.id = g.course_id) as course_title
    from public.communities g where g.sub_account_id = ${subAccountId} and g.kind = 'group' and g.status = 'published' order by g.position, g.created_at`);
  const events = await read<{ id: string; title: string; starts_at: string; community: string }>(sql`
    select e.id, e.title, e.starts_at::text, c.name as community
    from public.community_events e join public.communities c on c.id = e.community_id
    where e.sub_account_id = ${subAccountId} and c.status = 'published'
      and e.starts_at + make_interval(mins => e.duration_minutes) > now()
    order by e.starts_at limit 20`);
  const joinNote: Record<string, string> = { open: "Anyone can join", request: "People ask to join", closed: "Members only" };
  return [
    ...courses.map((c) => ({ kind: "course" as const, id: c.id, name: c.title, path: `/c/${c.id}`, note: c.bundle ? "Bundle" : null })),
    ...groups.map((g) => ({ kind: "group" as const, id: g.id, name: g.name, path: `/groups/${g.id}`, note: g.course_title ? `Course group: ${g.course_title}` : (joinNote[g.join_mode] ?? null) })),
    ...events.map((e) => ({ kind: "event" as const, id: e.id, name: e.title, path: `/calendar?e=${e.id}`, note: e.community, startsAt: new Date(e.starts_at).toISOString() })),
  ];
}
