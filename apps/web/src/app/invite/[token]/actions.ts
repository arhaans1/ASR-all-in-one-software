"use server";

import { acceptInvitation } from "@asr/core";
import { redirect } from "next/navigation";
import { runAction, type ActionState } from "@/lib/actions";
import { asUser } from "@/lib/session";
import { accountHome } from "@/lib/account-home";

export async function acceptInvitationAction(token: string, _: ActionState): Promise<ActionState> {
  let destination = "/";
  const result = await runAction(async () => {
    const r = await asUser((tx) => acceptInvitation(tx, token));
    destination = r.subAccountId ? accountHome(r.subAccountId) : `/agency/${r.agencyId}`;
  });
  if (result?.ok) redirect(destination);
  return result;
}
