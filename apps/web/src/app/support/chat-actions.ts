"use server";

import { UserFacingError, type ChatView } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser } from "@/lib/session";

/**
 * The Help button's chat (docs/SUPPORT.md "Support chat"). The person's messages and every read run as them (RLS and
 * the app.support_chat_* checks); only the assistant's answer is written by the server (app_service), after an
 * answer from the chat's model (ASR's key for agencies, the agency's own key for its client accounts) or, without one,
 * the matching help articles.
 */

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * The chat's code, loaded when an action runs rather than with this file: it brings the built-in help articles (~740 KB)
 * and the doc converters, and these actions are part of every page (the Help button is in the app's shell), so every
 * cold start loaded them.
 */
const chat = () => import("@asr/core/support-chat");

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
    const { getChatView, supportChatTurn, supportModelForThread } = await chat();
    const userId = await asUser(async (_tx, user) => user.sub);
    const db = getDatabase();
    const service = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(db, fn);
    const turn = await supportChatTurn(
      {
        asUser: (fn) => asUser((tx) => fn(tx)),
        service,
        userId,
        modelFor: (id) => supportModelForThread(service, id),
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
  return runDataAction(async () => {
    if (!UUID.test(threadId)) return null;
    const { getChatView } = await chat();
    return asUser((tx) => getChatView(tx, threadId));
  }, "supportChatLoad");
}

/** "Talk to a person" or "Raise a ticket". */
export async function supportChatHandoffAction(threadId: string, asTicket: boolean): Promise<DataResult<ChatView>> {
  return runDataAction(async () => {
    if (!UUID.test(threadId)) throw new UserFacingError("That chat wasn't found.");
    const { getChatView, handOffSupportChat } = await chat();
    const view = await asUser(async (tx) => {
      await handOffSupportChat(tx, threadId, asTicket);
      return getChatView(tx, threadId);
    });
    if (!view) throw new UserFacingError("That chat wasn't found.");
    return view;
  }, "supportChatHandoff");
}
