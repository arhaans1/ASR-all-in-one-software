import { sql } from "drizzle-orm";
import type { UserTx } from "@asr/db";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * "Open member portal" (docs/COURSES.md "Team in the portal"): the signed-in person's own portal contact in this client
 * account, linked (or made) now if they have Courses or Community here. The app then signs them in to the portal as that
 * contact: their own identity there, with every course and the community, not a preview of someone else.
 */
export async function openTeamPortal(tx: UserTx, subAccountId: string): Promise<string> {
  try {
    const [row] = (await tx.execute<{ id: string | null }>(sql`select app.team_portal_contact(${subAccountId}) as id`)) as unknown as { id: string | null }[];
    if (!row?.id) throw new UserFacingError("You need Courses or Community in this account to open the member portal.");
    return row.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need Courses or Community in this account to open the member portal.");
    throw error;
  }
}
