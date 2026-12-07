"use server";

import { canManage, deleteScoreRule, saveScoreRule, setScoreRuleOn, UserFacingError, type ScoreRuleInput } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

async function requireRuleEditor(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "automations");
  if (!canManage(ctx.level)) throw new UserFacingError("Only admins can change scoring rules.");
  return ctx;
}
const refresh = (subAccountId: string) => {
  revalidatePath(`/s/${subAccountId}/automations/lead-scoring`);
  revalidatePath(`/s/${subAccountId}/automations`);
};

/** Adds a scoring rule (ruleId null) or changes one (docs/CONTACTS.md "Scoring rules"). */
export async function saveScoreRuleAction(subAccountId: string, ruleId: string | null, input: ScoreRuleInput): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireRuleEditor(subAccountId);
    await asUser((tx) => saveScoreRule(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, ruleId, input));
    refresh(subAccountId);
  });
}

export async function setScoreRuleOnAction(subAccountId: string, ruleId: string, on: boolean): Promise<ActionState> {
  return runAction(async () => {
    await requireRuleEditor(subAccountId);
    await asUser((tx) => setScoreRuleOn(tx, subAccountId, ruleId, on));
    refresh(subAccountId);
  });
}

export async function deleteScoreRuleAction(subAccountId: string, ruleId: string): Promise<ActionState> {
  return runAction(async () => {
    await requireRuleEditor(subAccountId);
    await asUser((tx) => deleteScoreRule(tx, subAccountId, ruleId));
    refresh(subAccountId);
  });
}
