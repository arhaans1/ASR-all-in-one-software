import { ensureCommClientConversation, getCallAvailability, getCommConversation, getCommThread, listCallbacks, listCommCards, listCommMessages, pickCommTopic } from "@asr/core";
import { MessagesSquare } from "lucide-react";
import { notFound } from "next/navigation";
import { ClientCallExtensions } from "@/components/comm-calls/chat-extensions";
import { ChatPane } from "@/components/comm-hub/chat-pane";
import { CommHubExtras } from "@/components/comm-hub/hub-extras";
import { IntentLink as Link } from "@/components/intent-link";
import { DropdownItem } from "@/components/ui/overlay";
import { asUser, requireSubAccount } from "@/lib/session";

export const metadata = { title: "Team Chat" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The client's Team Chat (docs/COMM-HUB.md): the same conversation the agency sees in its Client Hub, from the client's
 * side. Everyone on the account can open it (even during the onboarding lock); what they may do (post, make topics)
 * comes from the database, and operator-only things (moves, system notes) never reach them. The agency's own team sees
 * the same client view here (no move notes, no topic or move controls); they manage the chat in the Client Hub.
 */
export default async function TeamChatPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ topic?: string; thread?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const ctx = await requireSubAccount(subAccountId);
  const data = await asUser(async (tx) => {
    const id = await ensureCommClientConversation(tx, subAccountId);
    const found = await getCommConversation(tx, id);
    if (!found) return null;
    const conversation = { ...found, isOperator: false, canManageTopics: false };
    const topic = pickCommTopic(conversation, sp.topic)!;
    const viewer = { isOperator: false };
    const page = await listCommMessages(tx, topic.id, viewer);
    const threadId = sp.thread && UUID.test(sp.thread) ? sp.thread : null;
    const thread = threadId ? await getCommThread(tx, threadId, viewer) : null;
    // Calls, callbacks and voice notes (docs/COMM-HUB.md "Calls, callbacks and voice notes").
    const [availability, callbacks] = [await getCallAvailability(tx, subAccountId), await listCallbacks(tx, id)];
    return { conversation, topicId: topic.id, ...page, threadId: thread ? threadId : null, thread, availability, callbacks, cards: await listCommCards(tx, id, { clientView: true }) };
  });
  if (!data) notFound();
  return (
    <div data-wide className="-mx-4 -my-6 flex h-[calc(100dvh-3.5rem)] min-h-[28rem] flex-col bg-surface sm:-mx-6 lg:-mx-8 lg:-my-8 lg:h-dvh">
      <ClientCallExtensions subAccountId={subAccountId} conversationId={data.conversation.id} me={ctx.userId} timeZone={data.conversation.timeZone} initialAvailability={data.availability} initialCallbacks={data.callbacks}>
      <CommHubExtras>
      <ChatPane
        agencyId={ctx.agency.id}
        me={ctx.userId}
        initial={{ ...data, now: new Date(Date.now() - 5_000).toISOString() }}
        clientView
        title="Team Chat"
        subtitle={`You and the ${ctx.agency.name} team`}
        menu={
          ctx.agencyMember ? (
            <DropdownItem asChild>
              <Link href={`/agency/${ctx.agency.id}/chat?c=${subAccountId}`}><MessagesSquare /> Open in Client Hub</Link>
            </DropdownItem>
          ) : null
        }
      />
      </CommHubExtras>
      </ClientCallExtensions>
    </div>
  );
}
