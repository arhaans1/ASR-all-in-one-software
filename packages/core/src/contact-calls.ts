import { contactCalls, contactNotes, profiles, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * Call log and pinned notes on a contact (docs/CONTACTS.md "Call log", "Pinned notes"; GoHighLevel's "Log a call").
 * The app places no calls (calls are skipped), so the team logs the ones made or taken on their own phones: direction,
 * outcome, how long, when and notes. Same access as the contact's notes (Contacts module, data scope, RLS).
 */

export const CALL_OUTCOMES = {
  connected: "Connected",
  no_answer: "No answer",
  voicemail: "Left a voicemail",
  busy: "Busy",
  wrong_number: "Wrong number",
} as const;
export type CallOutcome = keyof typeof CALL_OUTCOMES;
export const CALL_DIRECTIONS = { outbound: "Outgoing", inbound: "Incoming" } as const;

export const callInput = z.object({
  direction: z.enum(["outbound", "inbound"]).default("outbound"),
  outcome: z.enum(Object.keys(CALL_OUTCOMES) as [CallOutcome, ...CallOutcome[]], { error: "Pick how the call went." }),
  /** Minutes on the call (whole or decimal); empty when unknown. */
  durationMinutes: z.coerce.number().min(0, "Duration can't be negative.").max(1440, "That's longer than a day.").optional(),
  notes: z.string().trim().max(10_000, "Notes can be up to 10,000 characters.").optional(),
  /** When it happened; defaults to now. Can't be in the future. */
  calledAt: z.coerce.date().optional(),
});

export type ContactCall = {
  id: string;
  direction: keyof typeof CALL_DIRECTIONS;
  outcome: CallOutcome;
  durationSeconds: number | null;
  notes: string | null;
  calledAt: Date;
  loggedBy: string | null;
  loggedByName: string | null;
};

/** "4 min", "1 h 5 min", "45 s". */
export function callDuration(seconds: number | null): string | null {
  if (seconds == null) return null;
  if (seconds < 60) return `${seconds} s`;
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

export async function logCall(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  contactId: string,
  input: z.input<typeof callInput>,
  now = new Date(),
): Promise<string> {
  const d = callInput.parse(input);
  if (!z.uuid().safeParse(contactId).success) throw new UserFacingError("That contact no longer exists.");
  const calledAt = d.calledAt ?? now;
  if (Number.isNaN(+calledAt)) throw new UserFacingError("That date and time isn't valid.");
  if (+calledAt > +now + 5 * 60_000) throw new UserFacingError("A call can't be logged in the future.");
  try {
    const [row] = await tx
      .insert(contactCalls)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        contactId,
        direction: d.direction,
        outcome: d.outcome,
        durationSeconds: d.durationMinutes == null ? null : Math.round(d.durationMinutes * 60),
        notes: d.notes || null,
        calledAt,
        loggedBy: scope.userId,
      })
      .returning({ id: contactCalls.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error) || (error as { cause?: { code?: string } })?.cause?.code === "23503") throw new UserFacingError("You can't log calls for this contact.");
    throw error;
  }
}

export async function listCalls(tx: UserTx, subAccountId: string, contactId: string, limit = 100): Promise<ContactCall[]> {
  const rows = await tx
    .select({
      id: contactCalls.id,
      direction: contactCalls.direction,
      outcome: contactCalls.outcome,
      durationSeconds: contactCalls.durationSeconds,
      notes: contactCalls.notes,
      calledAt: contactCalls.calledAt,
      loggedBy: contactCalls.loggedBy,
      loggedByName: sql<string | null>`coalesce(nullif(btrim(${profiles.fullName}), ''), ${profiles.email})`,
    })
    .from(contactCalls)
    .leftJoin(profiles, eq(profiles.id, contactCalls.loggedBy))
    .where(and(eq(contactCalls.subAccountId, subAccountId), eq(contactCalls.contactId, contactId)))
    .orderBy(desc(contactCalls.calledAt))
    .limit(limit);
  return rows as ContactCall[];
}

export async function deleteCall(tx: UserTx, subAccountId: string, callId: string): Promise<void> {
  if (!z.uuid().safeParse(callId).success) throw new UserFacingError("That call is no longer logged.");
  const rows = await tx.delete(contactCalls).where(and(eq(contactCalls.subAccountId, subAccountId), eq(contactCalls.id, callId))).returning({ id: contactCalls.id });
  if (!rows.length) throw new UserFacingError("Only the person who logged this call, or an admin, can delete it.");
}

/** Pins a note to the top of the contact's notes, or unpins it. */
export async function pinNote(tx: UserTx, subAccountId: string, noteId: string, pinned: boolean): Promise<void> {
  if (!z.uuid().safeParse(noteId).success) throw new UserFacingError("That note no longer exists.");
  const rows = await tx
    .update(contactNotes)
    .set({ pinnedAt: pinned ? new Date() : null })
    .where(and(eq(contactNotes.subAccountId, subAccountId), eq(contactNotes.id, noteId)))
    .returning({ id: contactNotes.id });
  if (!rows.length) throw new UserFacingError("That note no longer exists.");
}
