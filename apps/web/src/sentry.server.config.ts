import * as Sentry from "@sentry/nextjs";
import { privacyOptions } from "@/lib/sentry-options";

// Node.js server runtime. Off until SENTRY_DSN (or NEXT_PUBLIC_SENTRY_DSN) is set.
const dsn = process.env.SENTRY_DSN ?? process.env.NEXT_PUBLIC_SENTRY_DSN;
if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
    // Errors always; traces for 100% in development, 10% in production (free plan).
    tracesSampleRate: process.env.NODE_ENV === "development" ? 1.0 : 0.1,
    // No runtime module hooks: they start Node's module-hooks thread (~100 ms of every cold start) to patch packages as
    // they load, for automatic spans we don't collect (buildTimeInstrumentation is off too, next.config.ts).
    enableRuntimeChannelInjection: false,
    // Logs are on by default in this SDK (Sentry.logger.*). Console output is not forwarded: it can hold contact data.
    // No personal data (IPs, cookies, headers, bodies, query strings); secret links redacted in errors, traces and logs.
    ...privacyOptions,
  });
}
