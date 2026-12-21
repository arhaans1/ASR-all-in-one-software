/**
 * WhatsApp (QR) worker, which also publishes the social planner's scheduled posts. Needs: DATABASE_URL (the app's own
 * database login), APP_ENCRYPTION_KEY (same as the app), WHATSAPP_WORKER_SECRET (24+ characters; same value in the
 * app), PORT (8080). Optional: SOCIAL_META_APP_SECRET (adds appsecret_proof to Graph calls), SOCIAL_PUBLISHER=off.
 */
import { baileysRetryPatched } from "./retry-log";
import { SessionManager } from "./sessions";
import { workerServer } from "./server";
import { startSocialPublisher } from "./social";
import { dbStore } from "./store";

const secret = process.env.WHATSAPP_WORKER_SECRET ?? "";
for (const name of ["DATABASE_URL", "APP_ENCRYPTION_KEY"]) if (!process.env[name]) throw new Error(`${name} is not set`);
if (secret.length < 24) throw new Error("WHATSAPP_WORKER_SECRET must be at least 24 characters");

// Without the patch, a retry from the recipient's phone goes out as a new fan-out and they keep "Waiting for this message".
if (!baileysRetryPatched()) console.error("[wa] Baileys isn't patched (patches/@whiskeysockets__baileys@7.2.1.patch): retries from recipients' phones won't be answered properly");
const store = dbStore();
const manager = new SessionManager(store);
const port = Number(process.env.PORT ?? 8080);
const server = workerServer(manager, store, secret).listen(port, () => console.log(`[wa] worker listening on :${port}`));
// Reconnect saved WhatsApp sessions; if the database isn't reachable yet, keep trying instead of crashing.
const resume = (attempt = 1): void => {
  manager.resume().catch((error: unknown) => {
    const wait = Math.min(60, attempt * 10);
    console.error(`[wa] couldn't load sessions (${(error as Error).message}); retrying in ${wait}s`);
    setTimeout(() => resume(attempt + 1), wait * 1000);
  });
};
resume();
// Copies of sent messages (for recipients' retry requests) are kept 7 days.
const prune = () =>
  manager.sent
    .prune()
    .then((n) => n && console.log(`[wa] pruned ${n} old sent-message copies`))
    .catch((e: unknown) => console.warn(`[wa] pruning sent-message copies failed: ${(e as Error).message}`));
const pruneTimer = setInterval(() => void prune(), 3600_000);
pruneTimer.unref();
setTimeout(() => void prune(), 60_000).unref();
const stopSocial = startSocialPublisher();

const stop = async () => {
  console.log("[wa] shutting down");
  stopSocial();
  clearInterval(pruneTimer);
  server.close();
  await manager.shutdown();
  process.exit(0);
};
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
