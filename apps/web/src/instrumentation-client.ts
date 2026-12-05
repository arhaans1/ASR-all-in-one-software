import * as Sentry from "@sentry/nextjs";
import { privacyOptions } from "@/lib/sentry-options";

/**
 * Browser SDK. Off until NEXT_PUBLIC_SENTRY_DSN is set. Session Replay only inside the signed-in app
 * (never on clients' public pages, forms, booking or webinar pages), with all text and media masked.
 * The free plan has few replays, so production records only sessions that hit an error.
 */
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
const production = process.env.NEXT_PUBLIC_VERCEL_ENV === "production";
const inApp = typeof window !== "undefined" && /^\/(s|agency|admin|account)(\/|$)/.test(window.location.pathname);

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.NEXT_PUBLIC_VERCEL_ENV ?? process.env.NODE_ENV,
    tracesSampleRate: process.env.NODE_ENV === "development" ? 1.0 : 0.1,
    replaysSessionSampleRate: inApp && !production ? 0.1 : 0,
    replaysOnErrorSampleRate: inApp ? 1.0 : 0,
    ...privacyOptions,
    // Noise from browser extensions and flaky networks.
    ignoreErrors: ["ResizeObserver loop", "Non-Error promise rejection captured", "NetworkError when attempting to fetch resource", "Failed to fetch", "Load failed"],
  });
  // Replay is about a third of the SDK: it loads as its own file, so public pages never download it.
  if (inApp) import("./lib/sentry-replay").then((m) => Sentry.addIntegration(m.sentryReplay())).catch(() => undefined);
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
