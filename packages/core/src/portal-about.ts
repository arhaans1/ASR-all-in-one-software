import { communities, communityJoinRequests, contacts, portalAboutStats, type UserTx } from "@asr/db";
import { and, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import type { AccessOffer as AboutOffer } from "./community";
import { hasPgCode, UserFacingError } from "./errors";
import type { EventRepeat } from "./community-events";

// The portal's public About page (docs/COURSES.md "About page"): what a signed-out visitor sees with Branding → About
// page on, joining the main community from it, and the visits and joins it brings. The portal reads run withService
// before any student session (app.portal_about, app.portal_join, app.portal_about_count); the team's numbers are read
// as the team member (RLS).

export type PortalAbout = {
  text: string | null;
  members: number;
  joinMode: "closed" | "open" | "request";
  questions: string[];
  courses: { id: string; title: string; description: string | null; coverUrl: string | null; lessons: number; offers: AboutOffer[] }[];
  groups: { id: string; name: string; description: string | null; iconUrl: string | null; coverUrl: string | null }[];
  /** The next 5 events, a repeating one once at its next date, with how it repeats (docs/COMMUNITY.md "Repeating events"). */
  events: { title: string; startsAt: string; durationMinutes: number; repeat: EventRepeat | null }[];
};

type Raw = {
  text: string | null;
  members: number;
  join_mode: PortalAbout["joinMode"];
  questions: string[];
  courses: { id: string; title: string; description: string | null; cover_url: string | null; lessons: number; offers: AboutOffer[] }[];
  groups: { id: string; name: string; description: string | null; icon_url: string | null; cover_url: string | null }[];
  events: { title: string; starts_at: string; duration_minutes: number; repeat?: EventRepeat | null }[];
};

/** What the About page shows, or null when it's off (run withService). */
export async function portalAbout(tx: UserTx, subAccountId: string): Promise<PortalAbout | null> {
  const [row] = await tx.execute<{ about: Raw | null }>(sql`select app.portal_about(${subAccountId}::uuid) as about`);
  const a = row?.about;
  if (!a) return null;
  return {
    text: a.text,
    members: Number(a.members) || 0,
    joinMode: a.join_mode,
    questions: a.questions ?? [],
    courses: (a.courses ?? []).map((c) => ({ id: c.id, title: c.title, description: c.description, coverUrl: c.cover_url, lessons: Number(c.lessons) || 0, offers: c.offers ?? [] })),
    groups: (a.groups ?? []).map((g) => ({ id: g.id, name: g.name, description: g.description, iconUrl: g.icon_url, coverUrl: g.cover_url })),
    events: (a.events ?? []).map((e) => ({ title: e.title, startsAt: e.starts_at, durationMinutes: e.duration_minutes, repeat: e.repeat ?? null })),
  };
}

/** A signed-out visitor opened the About page (run withService). */
export async function recordAboutVisit(tx: UserTx, subAccountId: string) {
  await tx.execute(sql`select app.portal_about_count(${subAccountId}::uuid, 'visit')`);
}

export type JoinOutcome = "joined" | "member" | "requested" | "pending" | "closed";

export const portalJoinInput = z.object({
  firstName: z.string().trim().min(1, "Enter your first name").max(100, "Keep your name under 100 characters"),
  lastName: z.string().trim().max(100, "Keep your name under 100 characters").default(""),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address")),
  answers: z.array(z.string().max(1000, "Keep each answer under 1,000 characters")).max(3).default([]),
});

/**
 * A visitor joins the main community from the About page (run withService, after the server's own rate limit). The
 * caller emails a sign-in link for "joined" and "member", and shows the same words for both, so the form never tells
 * who already has access.
 */
export async function portalJoin(tx: UserTx, subAccountId: string, input: z.input<typeof portalJoinInput>): Promise<JoinOutcome> {
  const parsed = portalJoinInput.safeParse(input);
  if (!parsed.success) throw new UserFacingError(parsed.error.issues[0]?.message ?? "Check your details");
  const d = parsed.data;
  try {
    const [row] = await tx.execute<{ r: JoinOutcome }>(
      sql`select app.portal_join(${subAccountId}::uuid, ${d.firstName}, ${d.lastName}, ${d.email}, ${sql`array[${sql.join(d.answers.map((x) => sql`${x}`), sql`, `)}]::text[]`}) as r`,
    );
    return row?.r ?? "closed";
  } catch (error) {
    if (hasPgCode(error, "22023")) {
      const cause = (error as { cause?: unknown }).cause;
      const message = `${error instanceof Error ? error.message : ""} ${cause instanceof Error ? cause.message : ""}`;
      throw new UserFacingError(/question/.test(message) ? "Please answer every question." : "Enter a valid email address.");
    }
    throw error;
  }
}

/** The About page's visits, joins and join requests over the last `days` days (RLS: Courses or Community). */
export async function aboutStats(tx: UserTx, subAccountId: string, days = 30) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const [row] = await tx
    .select({
      visits: sql<number>`coalesce(sum(${portalAboutStats.visits}), 0)::int`,
      joins: sql<number>`coalesce(sum(${portalAboutStats.joins}), 0)::int`,
      requests: sql<number>`coalesce(sum(${portalAboutStats.requests}), 0)::int`,
    })
    .from(portalAboutStats)
    .where(and(eq(portalAboutStats.subAccountId, subAccountId), gte(portalAboutStats.day, since)));
  return { days, visits: row?.visits ?? 0, joins: row?.joins ?? 0, requests: row?.requests ?? 0 };
}

/**
 * The community a join request is for, and the person's email (read as the team member: RLS). Approving a request to
 * join the main community from the About page emails them a sign-in link: they had no access before.
 */
export async function joinRequestTarget(tx: UserTx, subAccountId: string, requestId: string) {
  const [r] = await tx
    .select({ communityId: communityJoinRequests.communityId, kind: communities.kind, email: contacts.email })
    .from(communityJoinRequests)
    .innerJoin(communities, eq(communities.id, communityJoinRequests.communityId))
    .leftJoin(contacts, eq(contacts.id, communityJoinRequests.contactId))
    .where(and(eq(communityJoinRequests.subAccountId, subAccountId), eq(communityJoinRequests.id, requestId)));
  return r ?? null;
}
