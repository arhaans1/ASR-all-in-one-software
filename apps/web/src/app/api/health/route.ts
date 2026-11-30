import { pingDatabase } from "@asr/db";

export const dynamic = "force-dynamic";

/** Uptime check: confirms the server can reach the database. Reveals nothing else. */
export async function GET() {
  try {
    await pingDatabase();
    return Response.json({ ok: true, database: "up" });
  } catch (error) {
    console.error("health check failed", error);
    return Response.json({ ok: false, database: "down" }, { status: 503 });
  }
}
