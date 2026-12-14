import type { UserTx } from "@asr/db";
import { listBuildCheckpoints, listBuildMessages, listBuildSessions, type BuildSession } from "./sessions";

/**
 * The page editor's AI chat (docs/AI-BUILDER.md "In the page editor"): the page's own Build with AI chat is the newest
 * build about that page, and the panel shows its recent messages when it opens.
 */
export async function latestPageSession(tx: UserTx, subAccountId: string, pageId: string): Promise<BuildSession | null> {
  return (await listBuildSessions(tx, subAccountId, { targetId: pageId, limit: 10 })).find((b) => b.targetKind === "page") ?? null;
}

/** A line of the panel: what the person asked, the AI's replies, and after a message that changed something, its undo (the version before it). */
export type PageChatLine = { role: "user" | "assistant" | "undo"; text: string; undo?: number };

export async function pageChatHistory(tx: UserTx, subAccountId: string, pageId: string, limit = 30): Promise<{ sessionId: string | null; lines: PageChatLine[] }> {
  const session = await latestPageSession(tx, subAccountId, pageId);
  if (!session) return { sessionId: null, lines: [] };
  const [messages, checkpoints] = await Promise.all([listBuildMessages(tx, subAccountId, session.id), listBuildCheckpoints(tx, subAccountId, session.id)]);
  // The first version each turn made; undo goes back to the one before it.
  const firstVersion = new Map<number, number>();
  for (const c of checkpoints) firstVersion.set(c.turn, Math.min(firstVersion.get(c.turn) ?? c.version, c.version));
  const lines: PageChatLine[] = [];
  messages.forEach((m, i) => {
    const text = typeof m.content.text === "string" ? m.content.text.trim() : "";
    if (m.role !== "tool" && text) lines.push({ role: m.role === "user" ? "user" : "assistant", text });
    const endOfTurn = messages[i + 1]?.turn !== m.turn;
    const v = firstVersion.get(m.turn);
    if (endOfTurn && v !== undefined) lines.push({ role: "undo", text: "", undo: v - 1 });
  });
  return { sessionId: session.id, lines: lines.slice(-limit) };
}
