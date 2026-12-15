import { eventIcs, studentEvents, studentHome } from "@asr/core";
import { portalTx, portalViewer } from "@/lib/learn";
import { requestOrigin } from "@/lib/actions";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";

/**
 * One event (a repeating event: its series) as a calendar file, for members who can open its community ("Add to calendar": docs/COMMUNITY.md). Served
 * inline, so iPhone, iPad and Mac open Calendar's Add Event sheet (Apple Calendar); `?download=1` saves it instead (the
 * Outlook app or another calendar).
 */
export async function GET(req: Request, { params }: { params: Promise<{ subAccountId: string; eventId: string }> }) {
  const { subAccountId: sub, eventId } = await params;
  const contactId = (await portalViewer(sub))?.contactId;
  if (!contactId || !/^[0-9a-f-]{36}$/i.test(eventId)) return new Response("Not found", { status: 404 });
  const data = await portalTx(async (tx) => ({ list: await studentEvents(tx, sub, contactId), home: await studentHome(tx, sub, contactId) }));
  const event = data.list.events.find((e) => e.id === eventId);
  if (!event) return new Response("Not found", { status: 404 });
  // A repeating event: the whole series from its next date (docs/COMMUNITY.md "Repeating events").
  const body = eventIcs(event, data.home?.business_name ?? "Community", `${await requestOrigin()}${await portalBase(sub)}/calendar`, data.list.timezone);
  return new Response(body, {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": `${new URL(req.url).searchParams.get("download") === "1" ? "attachment" : "inline"}; filename="event-${eventId.slice(0, 8)}.ics"`,
      "cache-control": "private, no-store",
    },
  });
}
