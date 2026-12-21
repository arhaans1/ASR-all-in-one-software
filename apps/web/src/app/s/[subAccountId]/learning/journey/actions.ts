"use server";

import {
  deleteJourneyStep,
  JOURNEY_RULE_KINDS,
  markJourneyStep,
  reorderJourneySteps,
  saveJourneyStep,
  syncJourney,
  unmarkJourneyStep,
  UserFacingError,
  type EngagementScope,
  type JourneyRuleKind,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { learningPortals } from "@/lib/learning-portal";
import { asUser, requireModule } from "@/lib/session";

// The member journey (docs/COMMUNITY.md "Member journey"): as the person (RLS: "Moderate the community" or an account
// admin), in the community being worked on.

const page = (sub: string) => `/s/${sub}/learning/journey`;
async function scope(sub: string): Promise<EngagementScope> {
  const ctx = await requireModule(sub, "community");
  const { portal } = await learningPortals(sub);
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId, portalId: portal.id };
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONFIG_KEYS = ["module_id", "course_id", "lesson_id", "channel_id", "challenge_id", "app_id", "count", "days", "action_key", "event_key"] as const;

export async function journeyStepAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const id = formText(form, "id");
    const completionType = formText(form, "completionType") === "auto" ? "auto" : "manual";
    const kind = formText(form, "ruleKind");
    const ruleKind = completionType === "auto" && (JOURNEY_RULE_KINDS as readonly string[]).includes(kind) ? (kind as JourneyRuleKind) : null;
    const ruleConfig: Record<string, string> = {};
    for (const k of CONFIG_KEYS) {
      const v = formText(form, `cfg_${k}`).trim();
      if (v) ruleConfig[k] = v;
    }
    await asUser((tx) =>
      saveJourneyStep(tx, s, {
        id: uuid.test(id) ? id : undefined,
        phaseName: formText(form, "phaseName"),
        title: formText(form, "title"),
        description: formText(form, "description"),
        completionType,
        ruleKind,
        ruleConfig,
        requiredTierId: formText(form, "requiredTierId"),
        isEffortOnly: formText(form, "tracks") !== "result",
        ...(id ? { enabled: form.get("enabled") === "on" } : {}),
      }),
    );
    revalidatePath(page(sub));
    return { message: id ? "Step saved." : "Step added." };
  });
}

export async function deleteJourneyStepAction(sub: string, stepId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteJourneyStep(tx, sub, stepId));
    revalidatePath(page(sub));
    return { message: "Step deleted." };
  });
}

export async function moveJourneyStepAction(sub: string, order: string[], _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => reorderJourneySteps(tx, sub, order));
    revalidatePath(page(sub));
  });
}

export async function syncJourneyAction(sub: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const n = await asUser((tx) => syncJourney(tx, s.portalId!));
    revalidatePath(page(sub));
    return { message: n ? `${n.toLocaleString("en-IN")} automatic ${n === 1 ? "step" : "steps"} recorded.` : "Everyone's automatic steps are up to date." };
  });
}

export async function markJourneyAction(sub: string, contactId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const s = await scope(sub);
    const stepId = formText(form, "stepId");
    if (!uuid.test(stepId)) throw new UserFacingError("Pick a step.");
    await asUser((tx) => markJourneyStep(tx, s, stepId, contactId, formText(form, "note")));
    revalidatePath(page(sub));
    return { message: "Step ticked." };
  });
}

export async function unmarkJourneyAction(sub: string, contactId: string, stepId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await scope(sub);
    await asUser((tx) => unmarkJourneyStep(tx, sub, stepId, contactId));
    revalidatePath(page(sub));
    return { message: "Step unticked." };
  });
}
