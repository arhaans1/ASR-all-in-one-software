/**
 * Team members' phone numbers for admins (docs/AUTOMATIONS.md "Team phone numbers"): the number people keep on My profile, where
 * "Notify team" sends WhatsApp. One number per person for the whole app, so an admin sees and changes it only for people who
 * work nowhere outside their team (app.can_edit_member_phone); for the rest only whether there is one.
 */
import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { hasPgCode, UserFacingError } from "./errors";
import { normalizePhone } from "./phone";

export type TeamPhone = { userId: string; hasPhone: boolean; /** Only when the viewer may change it. */ phone: string | null; canEdit: boolean; /** The account's WhatsApp numbers (channel ids) it is the same as. */ sameAs: string[] };

/** The people of a client account (with agency-wide staff), or the agency's own team without `subAccountId`. Empty when not allowed. */
export async function teamPhones(tx: UserTx, agencyId: string, subAccountId: string | null = null): Promise<Map<string, TeamPhone>> {
  const rows = await tx.execute<{ user_id: string; has_phone: boolean; phone: string | null; can_edit: boolean; same_as: string[] }>(sql`select * from app.team_member_phones(${agencyId}::uuid, ${subAccountId}::uuid)`);
  return new Map(rows.map((r) => [r.user_id, { userId: r.user_id, hasPhone: r.has_phone, phone: r.phone, canEdit: r.can_edit, sameAs: r.same_as ?? [] }]));
}

/** Saves someone's number ("" removes it), with its country code when it's clear which one (Indian mobiles get +91). Returns it as saved. */
export async function setTeamMemberPhone(tx: UserTx, place: { agencyId: string; subAccountId?: string | null }, userId: string, raw: string): Promise<string> {
  const typed = raw.replace(/\s+/g, " ").trim();
  let phone = "";
  if (typed) {
    const r = normalizePhone(typed);
    if (!r.ok || !/^\+?[\d ().-]+$/.test(typed)) throw new UserFacingError("Enter the WhatsApp number with its country code, e.g. +91 98765 43210.");
    phone = r.e164;
  }
  try {
    await tx.execute(sql`select app.set_team_member_phone(${place.agencyId}::uuid, ${place.subAccountId ?? null}::uuid, ${userId}::uuid, ${phone})`);
  } catch (error) {
    if (hasPgCode(error, "22023")) {
      const e = error as { message?: string; cause?: { message?: string } };
      throw new UserFacingError(e.cause?.message ?? e.message ?? "Couldn't save the number.");
    }
    throw error;
  }
  return phone;
}
