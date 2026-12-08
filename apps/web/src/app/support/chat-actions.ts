"use server";

import { getChatView, handOffSupportChat, supportChatTurn, supportModelFromEnv, UserFacingError, type ChatView } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser } from "@/lib/session";

/**
 * The Help button's chat (docs/SUPPORT.md "Support chat"). The person's messages and every read run as them (RLS and
 * the app.support_chat_* checks); only the assistant's answer is written by the server (app_service), after an
 * answer from the platform's model (SUPPORT_AI_API_KEY) or, without one, the matching help articles.
 */

const UUID = /^[0-9a-f-]{36}$/i;

/** A message: a new chat for the agency or client account (scope), or the next one in an existing chat. */
export async function supportChatSendAction(
  scope: { agencyId: string; subAccountId: string | null },
  threadId: string | null,
  message: string,
): Promise<DataResult<ChatView>> {
  return runDataAction(async () => {
    if (!UUID.test(scope.agencyId) || (scope.subAccountId && !UUID.test(scope.subAccountId)) || (threadId && !UUID.test(threadId))) {
      throw new UserFacingError("That chat wasn't found.");
    }
    const userId = await asUser(async (_tx, user) => user.sub);
    const db = getDatabase();
    const turn = await supportChatTurn(
      {
        asUser: (fn) => asUser((tx) => fn(tx)),
        service: (fn) => withService(db, fn),
        userId,
        model: supportModelFromEnv(),
        log: (e) => console.error("support chat answer failed", e),
      },
      { threadId, scope, message, via: "chat" },
    );
    const view = await asUser((tx) => getChatView(tx, turn.threadId));
    if (!view) throw new UserFacingError("That chat wasn't found.");
    return view;
  }, "supportChatSend");
}

/** The chat as it is now (the widget asks every few seconds while a person has it). Null when it's gone. */
export async function supportChatLoadAction(threadId: string): Promise<DataResult<ChatView | null>> {
  return runDataAction(async () => (UUID.test(threadId) ? asUser((tx) => getChatView(tx, threadId)) : null), "supportChatLoad");
}

/** "Talk to a person" or "Raise a ticket". */
export async function supportChatHandoffAction(threadId: string, asTicket: boolean): Promise<DataResult<ChatView>> {
  return runDataAction(async () => {
    if (!UUID.test(threadId)) throw new UserFacingError("That chat wasn't found.");
    const view = await asUser(async (tx) => {
      await handOffSupportChat(tx, threadId, asTicket);
      return getChatView(tx, threadId);
    });
    if (!view) throw new UserFacingError("That chat wasn't found.");
    return view;
  }, "supportChatHandoff");
}
