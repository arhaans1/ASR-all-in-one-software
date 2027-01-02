import { bookingGate } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { corsPreflight, PUBLIC_CORS } from "@/lib/cors";

export const dynamic = "force-dynamic";
export const OPTIONS = corsPreflight;

/**
 * Whether this visitor may book here (docs/CALENDARS.md "Only for people who passed the AI check"): their signed contact
 * link (asr_c) in, yes or no out. The booking itself checks again.
 */
export async function POST(request: Request, { params }: { params: Promise<{ calendarId: string }> }) {
  const { calendarId } = await params;
  const headers = { ...PUBLIC_CORS, "cache-control": "no-store" };
  const body = (await request.json().catch(() => null)) as { contact_token?: unknown } | null;
  const gate = await withService(getDatabase(), (tx) => bookingGate(tx, calendarId, body?.contact_token));
  return Response.json({ open: gate.open }, { headers });
}
