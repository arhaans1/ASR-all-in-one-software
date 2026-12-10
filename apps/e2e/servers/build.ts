/** Builds the web app for the end-to-end tests (it must point at the fake Supabase Auth, inlined at build time). */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildEnv } from "./env";

const cwd = fileURLToPath(new URL("../../web", import.meta.url));
// The web package's own build script (the light form first, then Next.js).
const r = spawnSync("pnpm", ["run", "build"], { cwd, env: { ...process.env, ...buildEnv }, stdio: "inherit" });
process.exit(r.status ?? 1);
