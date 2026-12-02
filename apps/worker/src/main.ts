/**
 * WhatsApp (QR) worker. Needs: DATABASE_URL (the app's own database login), APP_ENCRYPTION_KEY
 * (same as the app), WHATSAPP_WORKER_SECRET (24+ characters; same value in the app), PORT (8080).
 */
import { SessionManager } from "./sessions";
import { workerServer } from "./server";
import { dbStore } from "./store";

const secret = process.env.WHATSAPP_WORKER_SECRET ?? "";
for (const name of ["DATABASE_URL", "APP_ENCRYPTION_KEY"]) if (!process.env[name]) throw new Error(`${name} is not set`);
if (secret.length < 24) throw new Error("WHATSAPP_WORKER_SECRET must be at least 24 characters");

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

const stop = async () => {
  console.log("[wa] shutting down");
  server.close();
  await manager.shutdown();
  process.exit(0);
};
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
