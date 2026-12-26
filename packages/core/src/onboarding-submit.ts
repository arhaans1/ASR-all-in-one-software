import { type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { getClientIntake, submitIntake, syncIntakeSteps } from "./client-intake";
import { ensureCommClientConversation, getCommConversation, postCommMessage } from "./comm-hub";
import { pickCommTopic } from "./comm-hub-client";
import { completeOnboarding, getOnboardingLock } from "./onboarding-lock";

/**
 * The client's own line in Team Chat when they submit onboarding (docs/ONBOARDING-REVAMP.md "Team Chat note on
 * submit"), next to the team's email alert. Posted once: the first submit (or the submit that completed onboarding);
 * later edits and re-submits post nothing.
 */
export const ONBOARDING_CHAT = {
  /** This submit finished onboarding: the form is in and every required step is done. */
  completed: "Onboarding submitted and completed.",
  /** Submitted with steps still to do on the checklist (a managed account). */
  pending: "Onboarding form submitted. A few onboarding steps are still to do.",
  /** Submitted (an account without the onboarding checklist's completion). */
  submitted: "Onboarding form submitted.",
} as const;

type Scope = { agencyId: string; subAccountId: string; userId: string };

/**
 * Posts a line in the account's Team Chat (its default topic) as the signed-in person, through app.comm_post_message
 * (RLS: only someone who can post there). Never fails the caller: a refusal is logged and null returned. Team Chat's
 * normal delivery takes it from there (the tick's push fallback). A self-managed account has no chat with the agency, so
 * nothing is posted there.
 */
export async function postTeamChatLine(tx: UserTx, subAccountId: string, body: string): Promise<string | null> {
  try {
    return await tx.transaction(async (sp) => {
      const [account] = await sp.execute<{ off: boolean }>(sql`select app.comm_agency_chat_off(${subAccountId}::uuid) as off`);
      if (account?.off) return null;
      const conversation = await getCommConversation(sp, await ensureCommClientConversation(sp, subAccountId));
      const topic = conversation?.canPost ? pickCommTopic(conversation) : null;
      return topic ? await postCommMessage(sp, { topicId: topic.id, body }) : null;
    });
  } catch (error) {
    console.error("team chat line failed", (error as Error)?.message);
    return null;
  }
}

/**
 * The client (or someone for them) says the onboarding form is done: it's saved as submitted, the steps catch up with
 * the answers and files, onboarding completes if that was the last of it (a locked account opens and the team is
 * alerted; {@link completeOnboarding}), and for the client's own people, the first time, a line in Team Chat from them
 * ({@link ONBOARDING_CHAT}). The agency's team submitting for the client posts nothing.
 */
export async function submitOnboarding(tx: UserTx, scope: Scope, opts: { clientSide: boolean }) {
  const sub = scope.subAccountId;
  const [before, lockBefore] = await Promise.all([getClientIntake(tx, sub), getOnboardingLock(tx, sub)]);
  const firstSubmit = before.status !== "submitted";
  const saved = await submitIntake(tx, scope);
  const ticked = await syncIntakeSteps(tx, sub);
  const done = await completeOnboarding(tx, sub);
  // Completed by this submit, not before it (app.complete_onboarding answers "complete" again on every later call).
  const completedNow = done.complete && (done.unlocked || !lockBefore?.completedAt);
  const line = completedNow ? ONBOARDING_CHAT.completed : firstSubmit ? (lockBefore?.lockable && !done.complete ? ONBOARDING_CHAT.pending : ONBOARDING_CHAT.submitted) : null;
  const chatMessageId = opts.clientSide && line ? await postTeamChatLine(tx, sub, line) : null;
  return { status: saved.status, completion: saved.completion, ticked, complete: done.complete, unlocked: done.unlocked, firstSubmit, chatMessageId };
}
