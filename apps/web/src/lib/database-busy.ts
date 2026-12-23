import { isDatabaseBusy } from "@asr/db";

/** Seconds a caller is asked to wait before it tries again. */
export const BUSY_RETRY_SECONDS = 5;

/** What a request gets while the database is busy or out of reach (docs/ARCHITECTURE.md "When the database is busy"). */
export function busyResponse(): Response {
  return Response.json({ error: "The service is busy. Please try again in a few seconds." }, { status: 503, headers: { "retry-after": String(BUSY_RETRY_SECONDS), "cache-control": "no-store" } });
}

/**
 * A route handler that answers 503 with Retry-After when the database is busy, instead of an unexplained 500. Every other
 * error goes on as before. Not for cached (force-static) routes: their error must be thrown, or the cache would keep it.
 */
export function busyAs503<A extends unknown[]>(handler: (...args: A) => Promise<Response>): (...args: A) => Promise<Response> {
  return async (...args) => {
    try {
      return await handler(...args);
    } catch (error) {
      if (!isDatabaseBusy(error)) throw error;
      console.error("database busy", error instanceof Error ? ((error.cause as Error | undefined)?.message ?? error.name) : "error");
      return busyResponse();
    }
  };
}
