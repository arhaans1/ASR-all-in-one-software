"use server";

import { endImpersonation, extendSupportGrant, grantSupport, revokeSupportGrant, startImpersonation } from "@asr/core";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asRealUser, asUser, getImpersonation, IMPERSONATION_COOKIE, requireSubAccount, assertAgencySection } from "@/lib/session";

/**
 * Hierarchy phase 5. "Log in as" and support grants; every check is in the database
 * (app.start_impersonation, app.grant_support and friends).
 */

export async function startImpersonationAction(subAccountId: string, targetUserId: string, reason?: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireSubAccount(subAccountId);
    const id = await asRealUser((tx) => startImpersonation(tx, subAccountId, targetUserId, reason));
    (await cookies()).set(IMPERSONATION_COOKIE, id, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 3600 });
    return null;
  });
}

export async function exitImpersonationAction(): Promise<void> {
  const imp = await getImpersonation();
  const jar = await cookies();
  const id = jar.get(IMPERSONATION_COOKIE)?.value;
  const sub = id ? await asRealUser((tx) => endImpersonation(tx, id)) : null;
  jar.delete(IMPERSONATION_COOKIE);
  const back = sub ?? imp?.subAccountId;
  redirect(back ? `/s/${back}/team` : "/");
}

export async function grantSupportAction(agencyId: string, input: { platformUserId: string; subAccountId: string; hours: number; reason?: string }): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "support_access");
    const id = await asUser((tx) => grantSupport(tx, agencyId, input));
    revalidatePath(`/agency/${agencyId}/support`);
    return id;
  });
}

export async function extendSupportGrantAction(agencyId: string, grantId: string, hours: number): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "support_access");
    await asUser((tx) => extendSupportGrant(tx, grantId, hours));
    revalidatePath(`/agency/${agencyId}/support`);
    return null;
  });
}

export async function revokeSupportGrantAction(agencyId: string, grantId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await assertAgencySection(agencyId, "support_access");
    await asUser((tx) => revokeSupportGrant(tx, grantId));
    revalidatePath(`/agency/${agencyId}/support`);
    return null;
  });
}
