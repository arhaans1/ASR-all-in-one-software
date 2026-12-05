import { replayIntegration } from "@sentry/nextjs";

/** Session Replay (loaded separately, only inside the signed-in app), with all text and media masked. */
export const sentryReplay = () => replayIntegration({ maskAllText: true, blockAllMedia: true });
