import { watchBeatInput, watchWebinar } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

export const dynamic = "force-dynamic";

/**
 * Watch-time beats from the native webinar room (signed room token): JSON from fetch, or a text body
 * from navigator.sendBeacon when the page is hidden or closing.
 */
export async function POST(request: Request) {
  const text = await request.text().catch(() => "");
  if (text.length > 2000) return new Response(null, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  const parsed = watchBeatInput.safeParse(body);
  if (!parsed.success) return new Response(null, { status: 400 });
  await withService(getDatabase(), (tx) => watchWebinar(tx, parsed.data));
  return new Response(null, { status: 204 });
}
