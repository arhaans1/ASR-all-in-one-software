import { liveFeed, livePost, UserFacingError } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { ZodError } from "zod";

export const dynamic = "force-dynamic";

/** A live room's updates since `after`: the host's state, new messages, people in the room (signed room token). */
export async function GET(request: Request) {
  const u = new URL(request.url);
  const feed = await withService(getDatabase(), (tx) => liveFeed(tx, u.searchParams.get("token") ?? "", u.searchParams.get("after")));
  return feed ? Response.json(feed, { headers: { "cache-control": "no-store" } }) : Response.json({ error: "Not found" }, { status: 404 });
}

/** An attendee's chat message or question. */
export async function POST(request: Request) {
  const text = await request.text();
  if (text.length > 4000) return Response.json({ error: "Too much data." }, { status: 413 });
  const body = (JSON.parse(text || "{}") ?? {}) as { token?: string; body?: string; kind?: string };
  try {
    await withService(getDatabase(), (tx) => livePost(tx, String(body.token ?? ""), String(body.body ?? ""), body.kind === "question" ? "question" : "chat"));
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof ZodError) return Response.json({ error: error.issues[0]?.message ?? "Check your message." }, { status: 422 });
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 409 });
    console.error("live post failed", error);
    return Response.json({ error: "Something went wrong." }, { status: 500 });
  }
}
