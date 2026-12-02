import * as Sentry from "@sentry/nextjs";
import { privacyOptions } from "@/lib/sentry-options";

// Edge runtime (the proxy / middleware). Off until SENTRY_DSN (or NEXT_PUBLIC_SENTRY_DSN) is set.
const dsn = process.env.SENTRY_DSN ?? process.env.NEXT_PUBLIC_SENTRY_DSN;
if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
    tracesSampleRate: process.env.NODE_ENV === "development" ? 1.0 : 0.1,
    ...privacyOptions,
  });
}
