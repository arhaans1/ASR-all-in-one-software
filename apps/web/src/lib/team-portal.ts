import "server-only";
import { canOpenTeamPortal } from "@asr/core";
import { getDatabase, withUser, type UserClaims } from "@asr/db";
import { getClaimsFast } from "./supabase/jwks";
import { createSupabaseServerClient } from "./supabase/server";

/**
 * Team in the portal (docs/COURSES.md): whether the visitor of a signed-out portal is signed in to the app as someone
 * with Courses or Community in this account, so the portal can use that same login instead of asking them to sign in
 * again. Never redirects; null when they aren't signed in to the app (or the portal is on a client's own domain, where
 * the app's session cookie isn't sent).
 */
export async function teamPortalLogin(subAccountId: string): Promise<{ email: string | null } | null> {
  try {
    const supabase = await createSupabaseServerClient();
    const { data } = await getClaimsFast(supabase.auth);
    const claims = data?.claims as UserClaims | undefined;
    if (!claims?.sub) return null;
    const ok = await withUser(getDatabase(), claims, (tx) => canOpenTeamPortal(tx, subAccountId));
    return ok ? { email: typeof claims.email === "string" ? claims.email : null } : null;
  } catch {
    return null;
  }
}
