import { getCommConversation, getCommThread, listCommCards, listCommMessages, listCommMessagesSince, UserFacingError } from "@asr/core";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A chat's live updates (docs/COMM-HUB.md "Live updates"), read as the signed-in person (RLS): the conversation's
 * topics (unread counts) and people (online), and the open topic's messages since `?since=` (or the page before
 * `?before=`), and an open thread (`?thread=`). The browser asks on a Realtime ping (which carries no content) and on
 * a slow poll. `?view=client` (the client's Team Chat page) reads as the client does, even for the agency's team: no
 * move notes or "Moved from", no topic controls. `cards` are the chat's tickets and meetings for the cards under their
 * messages (docs/COMM-HUB.md "Tickets" and "Meetings"; RLS: a client sees only tickets posted on the message).
 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const conversation = q.get("conversation") ?? "";
  const topic = q.get("topic") ?? "";
  const thread = q.get("thread");
  const since = q.get("since");
  const before = q.get("before");
  const clientView = q.get("view") === "client";
  if (!UUID.test(conversation) || !UUID.test(topic) || (thread && !UUID.test(thread))) return Response.json({ error: "Pass ?conversation= and ?topic=." }, { status: 400 });
  const time = (v: string | null) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
  try {
    // A few seconds of overlap so nothing written while this read runs is missed (the browser drops repeats).
    const now = new Date(Date.now() - 5_000).toISOString();
    const body = await asUser(async (tx) => {
      const found = await getCommConversation(tx, conversation);
      if (!found || !found.topics.some((t) => t.id === topic)) return null;
      const conv = clientView ? { ...found, isOperator: false, canManageTopics: false } : found;
      const viewer = { isOperator: conv.isOperator };
      const page = time(before) ? await listCommMessages(tx, topic, { before: time(before), ...viewer }) : null;
      const messages = page ? page.messages : time(since) ? await listCommMessagesSince(tx, topic, time(since)!, viewer) : (await listCommMessages(tx, topic, viewer)).messages;
      return { now, conversation: conv, messages, more: page?.more ?? null, thread: thread ? await getCommThread(tx, thread, viewer) : null, cards: await listCommCards(tx, conversation, { clientView }) };
    });
    if (!body) return Response.json({ error: "This chat isn't there for you." }, { status: 404 });
    return Response.json(body, { headers: { "cache-control": "private, no-store" } });
  } catch (error) {
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
