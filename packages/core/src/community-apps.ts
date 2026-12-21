import { communityAppEvents, communityApps, communityAppState, communityAppTiers, communityTiers, contacts, type UserTx } from "@asr/db";
import { and, asc, count, countDistinct, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  APP_EVENT_KEY,
  APP_LIMITS,
  APP_PLACEMENTS,
  APP_REASONS,
  APP_SLUG,
  APP_STATUSES,
  type AppPlacement,
  type AppStatus,
} from "./community-app-runtime";
import { engagementDenied, portalIdOf, type EngagementScope } from "./community-points";
import { isForeignKeyViolation, isUniqueViolation, UserFacingError } from "./errors";

export * from "./community-app-runtime";

// Mini apps (docs/COMMUNITY.md "Mini apps"): small HTML/CSS/JS apps the team writes for one portal, shown sandboxed to
// members in the community and inside courses. The team's side runs as the person (RLS: Community to read, "Moderate
// the community" or an account admin to change); members' state and events come only through the portal's functions
// (app.student_app*, 1495).

/** "Habit Tracker!" → "habit-tracker" (an app's address in the portal: /apps/<slug>). */
export function appSlug(name: string): string {
  const s = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return s.length >= 2 ? s : `app-${s || "1"}`.slice(0, 60);
}

const events = z
  .union([z.array(z.string()), z.string()])
  .transform((v) => (Array.isArray(v) ? v : v.split(/[\s,]+/)).map((x) => x.trim()).filter(Boolean))
  .pipe(
    z
      .array(z.string().regex(APP_EVENT_KEY, "Event names use a-z, 0-9 and _ . : - (up to 60 characters), like habit.done"))
      .max(APP_LIMITS.events, `At most ${APP_LIMITS.events} events`)
      .transform((v) => [...new Set(v)]),
  );

const appInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1, "Name the app").max(80, "Keep the name under 80 characters"),
  slug: z.union([z.string().trim().toLowerCase().regex(APP_SLUG, "Use 2-60 lowercase letters, digits and dashes for the address"), z.literal("")]).optional(),
  description: z.string().trim().max(500, "Keep the description under 500 characters").optional().nullable(),
  icon: z.string().trim().max(40, "Use an icon name or one emoji").optional().nullable(),
  html: z.string().max(APP_LIMITS.html, "The HTML is over 200,000 characters").optional(),
  css: z.string().max(APP_LIMITS.css, "The CSS is over 100,000 characters").optional(),
  js: z.string().max(APP_LIMITS.js, "The JavaScript is over 200,000 characters").optional(),
  allowedEvents: events.optional(),
  placements: z.array(z.enum(APP_PLACEMENTS)).max(2).optional(),
  status: z.enum(APP_STATUSES).optional(),
});
export type CommunityAppInput = z.input<typeof appInput>;

export type CommunityAppRow = typeof communityApps.$inferSelect & { tierIds: string[]; members: number; events: number };

/** The portal's apps (every status), newest first, with their tiers and how many members used them. */
export async function listCommunityApps(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<CommunityAppRow[]> {
  const rows = await tx
    .select({
      a: communityApps,
      members: sql<number>`(select count(distinct x.contact_id) from (select s.contact_id from public.community_app_state s where s.app_id = "community_apps"."id" union select e.contact_id from public.community_app_events e where e.app_id = "community_apps"."id") x)`.mapWith(Number),
      events: sql<number>`(select count(*) from public.community_app_events e where e.app_id = "community_apps"."id")`.mapWith(Number),
    })
    .from(communityApps)
    .where(and(eq(communityApps.subAccountId, subAccountId), eq(communityApps.portalId, portalId)))
    .orderBy(desc(communityApps.createdAt));
  const tiers = rows.length
    ? await tx.select({ appId: communityAppTiers.appId, tierId: communityAppTiers.tierId }).from(communityAppTiers).where(inArray(communityAppTiers.appId, rows.map((r) => r.a.id)))
    : [];
  return rows.map((r) => ({ ...r.a, members: r.members, events: r.events, tierIds: tiers.filter((t) => t.appId === r.a.id).map((t) => t.tierId) }));
}

/** One app with its tiers (lowest first), or null. */
export async function getCommunityApp(tx: UserTx, subAccountId: string, appId: string) {
  const [a] = await tx.select().from(communityApps).where(and(eq(communityApps.id, appId), eq(communityApps.subAccountId, subAccountId)));
  if (!a) return null;
  const tiers = await tx
    .select({ id: communityTiers.id, name: communityTiers.name, rank: communityTiers.rank })
    .from(communityAppTiers)
    .innerJoin(communityTiers, eq(communityTiers.id, communityAppTiers.tierId))
    .where(eq(communityAppTiers.appId, appId))
    .orderBy(asc(communityTiers.rank));
  return { ...a, tiers, tierIds: tiers.map((t) => t.id) };
}
export type CommunityApp = NonNullable<Awaited<ReturnType<typeof getCommunityApp>>>;

function saveFailed(error: unknown, slug: string): never {
  if (isUniqueViolation(error)) throw new UserFacingError(`Another app in this community already uses the address "${slug}". Pick another.`);
  engagementDenied(error);
}

/**
 * Adds or changes an app. A new app is a draft unless a status is given; its address comes from its name unless set.
 * Changing the code bumps the version (members' open apps reload it). Publishing needs some HTML or JS.
 */
export async function saveCommunityApp(tx: UserTx, scope: EngagementScope, input: CommunityAppInput): Promise<string> {
  const v = appInput.parse(input);
  const was = v.id ? await getCommunityApp(tx, scope.subAccountId, v.id) : null;
  if (v.id && !was) throw new UserFacingError("That app is gone.");
  const html = v.html ?? was?.html ?? "";
  const css = v.css ?? was?.css ?? "";
  const js = v.js ?? was?.js ?? "";
  const status = v.status ?? (was?.status as AppStatus | undefined) ?? "draft";
  if (status === "published" && !html.trim() && !js.trim()) throw new UserFacingError("Add the app's HTML or JavaScript before publishing.");
  const slug = v.slug || was?.slug || appSlug(v.name);
  const codeChanged = !!was && (html !== was.html || css !== was.css || js !== was.js);
  const values = {
    name: v.name,
    slug,
    ...(v.description === undefined ? {} : { description: v.description || null }),
    ...(v.icon === undefined ? {} : { icon: v.icon || null }),
    html,
    css,
    js,
    ...(v.allowedEvents === undefined ? {} : { allowedEvents: v.allowedEvents }),
    ...(v.placements === undefined ? {} : { placements: [...new Set(v.placements)] }),
    status,
  };
  try {
    if (was) {
      const [row] = await tx
        .update(communityApps)
        .set({ ...values, ...(codeChanged ? { version: Math.min(was.version + 1, 1_000_000) } : {}) })
        .where(and(eq(communityApps.id, was.id), eq(communityApps.subAccountId, scope.subAccountId)))
        .returning({ id: communityApps.id });
      if (!row) throw new UserFacingError("That app is gone, or you need \"Moderate the community\".");
      return row.id;
    }
    const [row] = await tx
      .insert(communityApps)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId: portalIdOf(scope), ...values })
      .returning({ id: communityApps.id });
    return row!.id;
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    saveFailed(error, slug);
  }
}

/** Publish, unpublish (draft) or archive an app. Members' saved state is kept either way. */
export async function setCommunityAppStatus(tx: UserTx, scope: EngagementScope, appId: string, status: AppStatus) {
  const a = await getCommunityApp(tx, scope.subAccountId, appId);
  if (!a) throw new UserFacingError("That app is gone.");
  return saveCommunityApp(tx, scope, { id: a.id, name: a.name, status });
}

/** Deletes an app with its tiers and every member's state and events. */
export async function deleteCommunityApp(tx: UserTx, subAccountId: string, appId: string) {
  try {
    const rows = await tx.delete(communityApps).where(and(eq(communityApps.id, appId), eq(communityApps.subAccountId, subAccountId))).returning({ id: communityApps.id });
    if (!rows.length) throw new UserFacingError("That app is gone, or you need \"Moderate the community\".");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    engagementDenied(error);
  }
}

/** Which tiers open an app (empty: every member of the portal). Members with a higher tier open it too. */
export async function setCommunityAppTiers(tx: UserTx, scope: EngagementScope, appId: string, tierIds: string[]) {
  const ids = [...new Set(z.array(z.uuid()).max(50).parse(tierIds))];
  const a = await getCommunityApp(tx, scope.subAccountId, appId);
  if (!a) throw new UserFacingError("That app is gone.");
  try {
    await tx.delete(communityAppTiers).where(eq(communityAppTiers.appId, appId));
    if (ids.length)
      await tx
        .insert(communityAppTiers)
        .values(ids.map((tierId) => ({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId: a.portalId, appId, tierId })));
  } catch (error) {
    if (isForeignKeyViolation(error)) throw new UserFacingError("Pick tiers of this community.");
    engagementDenied(error);
  }
  return (await getCommunityApp(tx, scope.subAccountId, appId))!.tiers;
}

const name = (c: { firstName: string | null; lastName: string | null; email: string | null }) =>
  [c.firstName, c.lastName].filter(Boolean).join(" ").trim() || c.email || "Member";

/** Members' saved state in an app (newest first), optionally one member's. */
export async function listCommunityAppState(tx: UserTx, subAccountId: string, appId: string, opts: { contactId?: string; limit?: number } = {}) {
  const rows = await tx
    .select({
      contactId: communityAppState.contactId,
      key: communityAppState.stateKey,
      value: communityAppState.value,
      updatedAt: communityAppState.updatedAt,
      firstName: contacts.firstName,
      lastName: contacts.lastName,
      email: contacts.email,
    })
    .from(communityAppState)
    .innerJoin(contacts, eq(contacts.id, communityAppState.contactId))
    .where(
      and(
        eq(communityAppState.subAccountId, subAccountId),
        eq(communityAppState.appId, appId),
        opts.contactId ? eq(communityAppState.contactId, opts.contactId) : undefined,
      ),
    )
    .orderBy(desc(communityAppState.updatedAt))
    .limit(Math.min(Math.max(opts.limit ?? 200, 1), 1000));
  return rows.map((r) => ({ contactId: r.contactId, member: name(r), key: r.key, value: r.value, updatedAt: r.updatedAt }));
}

/** Events members' apps sent (newest first), by member, event or day (the account's "YYYY-MM-DD"). */
export async function listCommunityAppEvents(
  tx: UserTx,
  subAccountId: string,
  appId: string,
  opts: { contactId?: string; eventKey?: string; from?: string; to?: string; limit?: number } = {},
) {
  const day = (d?: string) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined);
  const where = and(
    eq(communityAppEvents.subAccountId, subAccountId),
    eq(communityAppEvents.appId, appId),
    opts.contactId ? eq(communityAppEvents.contactId, opts.contactId) : undefined,
    opts.eventKey ? eq(communityAppEvents.eventKey, opts.eventKey) : undefined,
    day(opts.from) ? gte(communityAppEvents.day, day(opts.from)!) : undefined,
    day(opts.to) ? lt(communityAppEvents.day, sql`${day(opts.to)}::date + 1`) : undefined,
  );
  const [rows, totals] = await Promise.all([
    tx
      .select({
        id: communityAppEvents.id,
        contactId: communityAppEvents.contactId,
        event: communityAppEvents.eventKey,
        payload: communityAppEvents.payload,
        day: communityAppEvents.day,
        createdAt: communityAppEvents.createdAt,
        firstName: contacts.firstName,
        lastName: contacts.lastName,
        email: contacts.email,
      })
      .from(communityAppEvents)
      .innerJoin(contacts, eq(contacts.id, communityAppEvents.contactId))
      .where(where)
      .orderBy(desc(communityAppEvents.createdAt))
      .limit(Math.min(Math.max(opts.limit ?? 200, 1), 1000)),
    tx
      .select({ event: communityAppEvents.eventKey, count: count(), members: countDistinct(communityAppEvents.contactId) })
      .from(communityAppEvents)
      .where(where)
      .groupBy(communityAppEvents.eventKey)
      .orderBy(desc(count())),
  ]);
  return {
    totals: totals.map((t) => ({ event: t.event, count: Number(t.count), members: Number(t.members) })),
    events: rows.map((r) => ({ id: r.id, contactId: r.contactId, member: name(r), event: r.event, payload: r.payload, day: r.day, createdAt: r.createdAt })),
  };
}

// ── The portal (withService, after the signed student session) ───────────────────────────────────────────────────

export type StudentAppCard = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  icon: string | null;
  placements: AppPlacement[];
  version: number;
  locked: boolean;
  tiers: { id: string; name: string }[];
};
export type StudentApp = StudentAppCard & {
  html?: string;
  css?: string;
  js?: string;
  allowed_events?: string[];
  state?: Record<string, unknown>;
  checkins?: boolean;
};

export async function studentApps(tx: UserTx, subAccountId: string, contactId: string, placement: AppPlacement | null = null): Promise<StudentAppCard[]> {
  const [r] = await tx.execute<{ r: StudentAppCard[] | null }>(sql`select app.student_apps(${subAccountId}, ${contactId}, ${placement}) as r`);
  return r?.r ?? [];
}

/** One app by its address (slug) or id: the code and the member's state when it's open to them. */
export async function studentApp(tx: UserTx, subAccountId: string, contactId: string, slugOrId: string): Promise<StudentApp | null> {
  if (!/^[A-Za-z0-9-]{2,60}$/.test(slugOrId)) return null;
  const [r] = await tx.execute<{ r: StudentApp | null }>(sql`select app.student_app(${subAccountId}, ${contactId}, ${slugOrId}) as r`);
  return r?.r ?? null;
}

export async function studentAppState(tx: UserTx, subAccountId: string, contactId: string, appId: string): Promise<Record<string, unknown> | null> {
  const [r] = await tx.execute<{ r: Record<string, unknown> | null }>(sql`select app.student_app_state(${subAccountId}, ${contactId}, ${appId}) as r`);
  return r?.r ?? null;
}

const refused = (reason?: string) => new UserFacingError(APP_REASONS[reason ?? ""] ?? "That didn't work. Try again.");

/** Saves one key of the member's state (null removes it). */
export async function studentAppStateSet(tx: UserTx, subAccountId: string, contactId: string, appId: string, key: string, value: unknown) {
  const json = value === null || value === undefined ? null : JSON.stringify(value);
  const [r] = await tx.execute<{ r: { ok: boolean; reason?: string } }>(
    sql`select app.student_app_state_set(${subAccountId}, ${contactId}, ${appId}, ${key}, ${json}::jsonb) as r`,
  );
  if (!r?.r.ok) throw refused(r?.r.reason);
}

export type AppCheckin = { ok: boolean; new?: boolean; points?: number; streak?: number; reason?: string };

/** Records an allowed event; "checkin" is also the member's daily check-in (once a day everywhere). */
export async function studentAppEvent(tx: UserTx, subAccountId: string, contactId: string, appId: string, eventKey: string, payload: Record<string, unknown> = {}) {
  const [r] = await tx.execute<{ r: { ok: boolean; reason?: string; checkin?: AppCheckin } }>(
    sql`select app.student_app_event(${subAccountId}, ${contactId}, ${appId}, ${eventKey}, ${JSON.stringify(payload ?? {})}::jsonb) as r`,
  );
  if (!r?.r.ok) throw refused(r?.r.reason);
  return { checkin: r.r.checkin ?? null };
}
