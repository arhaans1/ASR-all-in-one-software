/**
 * The social planner's publisher (docs/SOCIAL.md "Publishing"), always on next to the WhatsApp (QR) worker
 * (apps/wa-worker) on the same server. Needs: DATABASE_URL (the app's own database login). Optional:
 * SOCIAL_META_APP_SECRET (adds appsecret_proof to Graph calls), SOCIAL_PUBLISHER=off.
 */
import { startSocialPublisher } from "./social";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
const stopSocial = startSocialPublisher();
// Keeps the process alive even when the publisher is turned off (the container would restart in a loop otherwise).
const keepAlive = setInterval(() => {}, 3600_000);

const stop = () => {
  console.log("[social] shutting down");
  stopSocial();
  clearInterval(keepAlive);
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
