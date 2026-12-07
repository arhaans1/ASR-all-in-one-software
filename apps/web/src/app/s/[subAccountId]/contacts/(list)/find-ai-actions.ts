"use server";

import { findContactsWithAi, type ContactFilter } from "@asr/core";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/** "Find with AI" in the Filter contacts dialog (docs/CONTACTS.md "Find with AI"): returns filters; nothing is saved. */
export async function findContactsWithAiAction(sub: string, text: string): Promise<DataResult<{ filter: ContactFilter; note: string }>> {
  return runDataAction(async () => {
    const ctx = await requireModule(sub, "contacts");
    return findContactsWithAi(asUser, { agencyId: ctx.agency.id, subAccountId: sub }, text);
  });
}
