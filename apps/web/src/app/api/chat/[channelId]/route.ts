import { chatMessages, publicChatWidget, sendChatMessage, startChat, UserFacingError } from "@asr/core";
import { getDatabase, withAnon, withService } from "@asr/db";
import { after } from "next/server";
import { ZodError } from "zod";
import { kickConversationAi } from "@/lib/conversation-ai";
import { kickConversationPush } from "@/lib/conversation-push";

// AI replies run after the response (an AI call can take several seconds).
export const maxDuration = 60;
export const dynamic = "force-dynamic";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, x-chat-token", "access-control-allow-methods": "GET, POST, OPTIONS" };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { ...CORS, "cache-control": "no-store" } });

const hits = new Map<string, number[]>();
/** At most `max` calls per 10 minutes per key (per server instance; the database has its own limits too). */
function tooMany(key: string, max: number) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 600_000);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5000) hits.clear();
  return recent.length > max;
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}

/** Without a token: the widget's look (404 when off). With `x-chat-token`: the chat's messages after `?after=`. */
export async function GET(request: Request, { params }: { params: Promise<{ channelId: string }> }) {
  const { channelId } = await params;
  const db = getDatabase();
  const token = request.headers.get("x-chat-token");
  if (!token) {
    const widget = await withAnon(db, (tx) => publicChatWidget(tx, channelId));
    return widget ? json({ widget }) : json({ error: "Chat isn't available." }, 404);
  }
  const afterCursor = new URL(request.url).searchParams.get("after");
  const messages = await withService(db, (tx) => chatMessages(tx, channelId, token, afterCursor));
  return messages ? json({ messages }) : json({ error: "Your chat has expired. Please start a new one." }, 401);
}

/** `{ action: "start", name, email, phone, message }` → `{ token }`; `{ action: "send", body }` with `x-chat-token`. */
export async function POST(request: Request, { params }: { params: Promise<{ channelId: string }> }) {
  const { channelId } = await params;
  const text = await request.text();
  if (text.length > 10_000) return json({ error: "Too much data." }, 413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: "Invalid request." }, 400);
  }
  const ip = (request.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  const db = getDatabase();
  try {
    if (body.action === "start") {
      // Bots fill the hidden field.
      if (typeof body.hp === "string" && body.hp.trim()) return json({ token: null });
      if (tooMany(`start:${channelId}:${ip}`, 5)) return json({ error: "Too many chats started. Please try again later." }, 429);
      const token = await withAnon(db, (tx) =>
        startChat(tx, channelId, { name: String(body.name ?? ""), email: String(body.email ?? ""), phone: String(body.phone ?? ""), message: String(body.message ?? "") }),
      );
      // AI replies, if they're on (docs/CONVERSATIONS.md "AI replies").
      if (token) after(kickConversationAi);
      if (token) after(kickConversationPush);
      return json({ token });
    }
    if (body.action === "send") {
      const token = request.headers.get("x-chat-token") ?? "";
      if (tooMany(`send:${channelId}:${ip}`, 60)) return json({ error: "Too many messages. Please wait a minute and try again." }, 429);
      await withService(db, (tx) => sendChatMessage(tx, channelId, token, String(body.body ?? "")));
      after(kickConversationAi);
      after(kickConversationPush);
      return json({ ok: true });
    }
    return json({ error: "Invalid request." }, 400);
  } catch (error) {
    if (error instanceof UserFacingError) return json({ error: error.message }, 400);
    if (error instanceof ZodError) return json({ error: error.issues[0]?.message ?? "Check your details and try again." }, 400);
    console.error("chat widget", error);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
}
