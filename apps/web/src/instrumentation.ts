import * as Sentry from "@sentry/nextjs";
import { privateDataCollection, scrubEvent } from "@/lib/sentry-options";

/**
 * Error tracking with Sentry (free Developer plan). Off until SENTRY_DSN is set. No personal data
 * is sent (no IPs, cookies or request bodies), and only a small share of requests is traced.
 */
export function register() {
  const dsn = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
    release: process.env.VERCEL_GIT_COMMIT_SHA,
    dataCollection: privateDataCollection,
    beforeSend: scrubEvent,
    tracesSampleRate: 0,
  });
}

export const onRequestError = Sentry.captureRequestError;
