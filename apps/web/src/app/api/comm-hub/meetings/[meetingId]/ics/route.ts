import { getCommMeeting } from "@asr/core";
import { meetingIcs } from "@asr/core/comm-cards-client";
import { asUser } from "@/lib/session";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A chat meeting's .ics file (docs/COMM-HUB.md "Meetings": Add to calendar, and the fallback when the organiser has
 * no calendar connected), read as the signed-in person (RLS: people in its chat).
 */
export async function GET(_request: Request, { params }: { params: Promise<{ meetingId: string }> }) {
  const { meetingId } = await params;
  if (!UUID.test(meetingId)) return new Response("Not found", { status: 404 });
  const meeting = await asUser((tx) => getCommMeeting(tx, meetingId));
  if (!meeting) return new Response("Not found", { status: 404 });
  const file = meeting.title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "meeting";
  return new Response(meetingIcs(meeting), {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": `attachment; filename="${file}.ics"`,
      "cache-control": "private, no-store",
    },
  });
}
