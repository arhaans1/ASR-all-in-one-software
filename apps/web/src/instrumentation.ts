import * as Sentry from "@sentry/nextjs";

/** Loads the Sentry SDK for the runtime this server instance runs in. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") await import("./sentry.server.config");
  if (process.env.NEXT_RUNTIME === "edge") await import("./sentry.edge.config");
}

// Captures errors from Server Components, route handlers, the proxy and server actions.
export const onRequestError = Sentry.captureRequestError;
