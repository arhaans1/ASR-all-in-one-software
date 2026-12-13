import { sql } from "drizzle-orm";
import type { UserTx } from "@asr/db";

/**
 * Member onboarding in the portal (docs/COURSES.md "Onboarding"): what the signed-in member still has to see. Every
 * part is null when there's nothing; the whole thing is null when the team turned nothing on or the member is done.
 */
export type ChecklistKey = "guidelines" | "profile" | "post" | "comment" | "lesson";
export type MemberOnboarding = {
  welcome: { title: string | null; text: string | null } | null;
  guidelines: { text: string; changed: boolean } | null;
  checklist: { key: ChecklistKey; done: boolean }[] | null;
};

/**
 * Run withService after the signed student session (app.student_onboarding). The first call with onboarding on starts
 * the member's checklist week.
 */
export async function studentOnboarding(tx: UserTx, subAccountId: string, contactId: string): Promise<MemberOnboarding | null> {
  const [row] = await tx.execute<{ o: MemberOnboarding | null }>(sql`select app.student_onboarding(${subAccountId}::uuid, ${contactId}::uuid) as o`);
  return row?.o ?? null;
}

/** The member closed the welcome, accepted the guidelines or hid the checklist (app.student_onboarding_done). */
export async function studentOnboardingDone(tx: UserTx, subAccountId: string, contactId: string, what: "welcome" | "guidelines" | "checklist"): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.student_onboarding_done(${subAccountId}::uuid, ${contactId}::uuid, ${what}) as ok`);
  return row?.ok ?? false;
}
