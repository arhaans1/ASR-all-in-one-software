/**
 * Starts everything the end-to-end tests need: a fresh, migrated database, the fake Supabase Auth, the
 * outside-services mock, and the built web app (`pnpm --filter @asr/e2e build` first). Playwright runs this
 * as its web server and waits for the app's /api/health.
 */
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { runMigrations } from "../../../packages/db/src/migrate";
import { APP_PORT, AUTH_PORT, e2eDatabaseUrl, MOCK_PORT, runtimeEnv } from "./env";
import { startFakeAuth } from "./fake-auth";
import { startMocks } from "./mocks";

const dbUrl = e2eDatabaseUrl();
// E2E_KEEP_DB=1 keeps the database from the last run (e.g. the large synthetic data of perf/scale.perf.ts) and only
// applies new migrations; locally only, never in CI.
if (!process.env.E2E_KEEP_DB) {
  const admin = new URL(dbUrl);
  admin.pathname = "/postgres";
  const server = postgres(admin.toString(), { max: 1, onnotice: () => {} });
  await server.unsafe("DROP DATABASE IF EXISTS asr_e2e WITH (FORCE)");
  await server.unsafe("CREATE DATABASE asr_e2e");
  await server.end();
  const setup = postgres(dbUrl, { max: 1, onnotice: () => {} });
  await setup.unsafe(await readFile(new URL("../../../packages/db/test/supabase-stub.sql", import.meta.url), "utf8"));
  await setup.end();
}
await runMigrations(dbUrl);
console.log("[e2e] database ready");

const auth = startFakeAuth(AUTH_PORT, dbUrl);
const mocks = startMocks(MOCK_PORT);
console.log(`[e2e] fake auth on ${AUTH_PORT}, mocks on ${MOCK_PORT}`);

const preload = fileURLToPath(new URL("./fetch-preload.mjs", import.meta.url));
const webDir = fileURLToPath(new URL("../../web", import.meta.url));
const app = spawn("pnpm", ["exec", "next", "start", "-p", String(APP_PORT)], { cwd: webDir, env: { ...process.env, ...runtimeEnv(preload) }, stdio: "inherit" });
const stop = async () => {
  app.kill("SIGTERM");
  mocks.close();
  await auth.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
app.on("exit", (code) => {
  console.error(`[e2e] app exited (${code})`);
  process.exit(code ?? 1);
});
