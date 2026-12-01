import { askQuestion, myQuestions, UserFacingError, voteInPoll } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { ZodError } from "zod";

export const dynamic = "force-dynamic";

/** The attendee's own questions and the team's answers (signed room token). */
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token") ?? "";
  const questions = await withService(getDatabase(), (tx) => myQuestions(tx, token));
  return Response.json({ questions });
}

/** Poll votes and questions from the room. */
export async function POST(request: Request) {
  const text = await request.text();
  if (text.length > 4000) return Response.json({ error: "Too much data." }, { status: 413 });
  const body = (JSON.parse(text || "{}") ?? {}) as { token?: string; action?: string; pollId?: string; choice?: number; body?: string; at?: number };
  const token = String(body.token ?? "");
  try {
    if (body.action === "vote") {
      const counts = await withService(getDatabase(), (tx) => voteInPoll(tx, token, String(body.pollId ?? ""), Number(body.choice)));
      return counts ? Response.json({ counts }) : Response.json({ error: "That poll is closed." }, { status: 409 });
    }
    if (body.action === "ask") {
      await withService(getDatabase(), (tx) => askQuestion(tx, token, String(body.body ?? ""), Number(body.at) || 0));
      return Response.json({ ok: true });
    }
    return Response.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    if (error instanceof ZodError) return Response.json({ error: error.issues[0]?.message ?? "Check your message." }, { status: 422 });
    if (error instanceof UserFacingError) return Response.json({ error: error.message }, { status: 409 });
    console.error("webinar room action failed", error);
    return Response.json({ error: "Something went wrong." }, { status: 500 });
  }
}
