import { eventIcs, studentEvents, studentHome } from "@asr/core";
import { portalTx, portalViewer } from "@/lib/learn";
import { requestOrigin } from "@/lib/actions";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";

/** One event as an .ics file, for members who can open its community (Apple Calendar, Outlook). */
export async function GET(_: Request, { params }: { params: Promise<{ subAccountId: string; eventId: string }> }) {
  const { subAccountId: sub, eventId } = await params;
  const contactId = (await portalViewer(sub))?.contactId;
  if (!contactId || !/^[0-9a-f-]{36}$/i.test(eventId)) return new Response("Not found", { status: 404 });
  const data = await portalTx(async (tx) => ({ list: await studentEvents(tx, sub, contactId), home: await studentHome(tx, sub, contactId) }));
  const event = data.list.events.find((e) => e.id === eventId);
  if (!event) return new Response("Not found", { status: 404 });
  const body = eventIcs(event, data.home?.business_name ?? "Community", `${await requestOrigin()}${await portalBase(sub)}/calendar`);
  return new Response(body, {
    headers: {
      "content-type": "text/calendar; charset=utf-8",
      "content-disposition": `attachment; filename="event-${eventId.slice(0, 8)}.ics"`,
      "cache-control": "private, no-store",
    },
  });
}
