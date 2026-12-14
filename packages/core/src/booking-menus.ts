import { bookingMenus, calendars, type UserTx } from "@asr/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";

/**
 * Booking menus (docs/CALENDARS.md "Booking menus"): one public page, `/book/menu/<id>`, that lists several of a
 * client account's calendars in the order chosen, each opening its own booking page (GoHighLevel's calendar groups /
 * service menu). Read and changed as the signed-in person (row-level security: everyone with Calendars sees them,
 * those who manage the account change them); the public page reads `app.get_public_booking_menu` as the visitor.
 */

export const bookingMenuInput = z.object({
  name: z.string().trim().min(1, "Give the menu a name.").max(120, "Keep the name under 120 characters."),
  description: z
    .string()
    .trim()
    .max(2000, "Keep the description under 2,000 characters.")
    .optional()
    .nullable()
    .transform((v) => v || null),
  calendarIds: z.array(z.uuid()).max(20, "A menu can list up to 20 calendars.").default([]),
  status: z.enum(["active", "inactive"]).default("active"),
});
export type BookingMenuInput = z.input<typeof bookingMenuInput>;

export type BookingMenu = { id: string; name: string; description: string | null; calendarIds: string[]; status: "active" | "inactive"; updatedAt: Date };

const columns = {
  id: bookingMenus.id,
  name: bookingMenus.name,
  description: bookingMenus.description,
  calendarIds: bookingMenus.calendarIds,
  status: bookingMenus.status,
  updatedAt: bookingMenus.updatedAt,
};

export async function listBookingMenus(tx: UserTx, subAccountId: string): Promise<BookingMenu[]> {
  const rows = await tx.select(columns).from(bookingMenus).where(eq(bookingMenus.subAccountId, subAccountId)).orderBy(asc(bookingMenus.name), asc(bookingMenus.createdAt));
  return rows as BookingMenu[];
}

export async function getBookingMenu(tx: UserTx, subAccountId: string, menuId: string): Promise<BookingMenu | null> {
  if (!/^[0-9a-f-]{36}$/i.test(menuId)) return null;
  const [row] = await tx.select(columns).from(bookingMenus).where(and(eq(bookingMenus.subAccountId, subAccountId), eq(bookingMenus.id, menuId)));
  return (row as BookingMenu | undefined) ?? null;
}

/** Creates a menu (no `menuId`) or replaces one's settings. The calendars must be the account's own; duplicates are dropped. */
export async function saveBookingMenu(tx: UserTx, scope: { agencyId: string; subAccountId: string }, input: BookingMenuInput, menuId?: string): Promise<string> {
  const d = bookingMenuInput.parse(input);
  const ids = [...new Set(d.calendarIds)];
  if (ids.length) {
    const found = await tx.select({ id: calendars.id }).from(calendars).where(and(eq(calendars.subAccountId, scope.subAccountId), inArray(calendars.id, ids)));
    if (found.length !== ids.length) throw new UserFacingError("Pick calendars from this account.");
  }
  const values = { name: d.name, description: d.description, calendarIds: ids, status: d.status };
  if (menuId) {
    const done = await tx
      .update(bookingMenus)
      .set(values)
      .where(and(eq(bookingMenus.subAccountId, scope.subAccountId), eq(bookingMenus.id, menuId)))
      .returning({ id: bookingMenus.id });
    if (!done.length) throw new UserFacingError("Booking menu not found, or you can't change it.");
    return done[0]!.id;
  }
  const [row] = await tx
    .insert(bookingMenus)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, ...values })
    .returning({ id: bookingMenus.id });
  return row!.id;
}

export async function deleteBookingMenu(tx: UserTx, subAccountId: string, menuId: string): Promise<boolean> {
  const done = await tx.delete(bookingMenus).where(and(eq(bookingMenus.subAccountId, subAccountId), eq(bookingMenus.id, menuId))).returning({ id: bookingMenus.id });
  return done.length > 0;
}

export type PublicMenuCalendar = {
  id: string;
  name: string;
  description: string | null;
  durationMinutes: number;
  durationOptions: number[] | null;
  location: string | null;
  kind: string;
  seatsPerSlot: number;
  hostName: string | null;
  hostPhotoUrl: string | null;
};
export type PublicBookingMenu = {
  id: string;
  subAccountId: string;
  name: string;
  description: string | null;
  businessName: string;
  branding: { logoUrl?: string; primaryColor?: string };
  calendars: PublicMenuCalendar[];
};

/** The public page's menu (the visitor's read): null when it's missing, turned off or its account is gone. */
export async function getPublicBookingMenu(tx: UserTx, menuId: string): Promise<PublicBookingMenu | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(menuId)) return null;
  const rows = await tx.execute<Record<string, unknown>>(sql`select * from app.get_public_booking_menu(${menuId})`);
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id as string,
    subAccountId: r.sub_account_id as string,
    name: r.name as string,
    description: (r.description as string | null) ?? null,
    businessName: r.business_name as string,
    branding: (r.branding as PublicBookingMenu["branding"]) ?? {},
    calendars: ((r.calendars as PublicMenuCalendar[]) ?? []).map((c) => ({ ...c, description: c.description ?? null, location: c.location ?? null, hostName: c.hostName ?? null, hostPhotoUrl: c.hostPhotoUrl ?? null, durationOptions: c.durationOptions ?? null })),
  };
}

/** "30 min", "1 hour", or "30 min or 1 hour" when visitors pick the length. */
export function menuLengthLabel(c: Pick<PublicMenuCalendar, "durationMinutes" | "durationOptions">): string {
  const one = (m: number) => (m % 60 === 0 ? `${m / 60} hour${m === 60 ? "" : "s"}` : m > 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
  const all = [...new Set([c.durationMinutes, ...(c.durationOptions ?? [])])].sort((a, b) => a - b).map(one);
  return all.length > 1 ? `${all.slice(0, -1).join(", ")} or ${all.at(-1)}` : all[0]!;
}
