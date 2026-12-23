import { pingDatabase } from "@asr/db";
import { withDeadline } from "@/lib/with-deadline";

export const dynamic = "force-dynamic";

/** A database that can't answer `select 1` in this time is down for visitors; the pooler itself would wait 15 seconds. */
const PING_MS = 5000;
const headers = { "cache-control": "no-store" };

/** Uptime check: confirms the server can reach the database. Reveals nothing else. */
export async function GET() {
  try {
    await withDeadline(pingDatabase(), PING_MS);
    return Response.json({ ok: true, database: "up" }, { headers });
  } catch (error) {
    console.error("health check failed", error);
    return Response.json({ ok: false, database: "down" }, { status: 503, headers: { ...headers, "retry-after": "5" } });
  }
}
