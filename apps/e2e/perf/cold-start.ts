/**
 * How long an app page takes on a fresh server (a cold start: the function's code is loaded and run for the first
 * time), against the same page once warm. Run after `pnpm --filter @asr/e2e e2e:build`, with the e2e servers running (the
 * database, auth and mocks; the app's own port 3100 isn't used):
 *
 *   pnpm --filter @asr/e2e exec tsx perf/cold-start.ts
 *
 * Starts `next start` COLD_RUNS times (default 5) on port 3300 with the e2e settings and asks each fresh server for the
 * pages in COLD_PATHS, signed in with the session cookie in COLD_COOKIE (e.g. one saved from a signed-in browser on the
 * e2e servers; without it, signed out, the pages only redirect to sign-in).
 * Prints the median first request, second request and server start time. COLD_PROFILE=1 also writes a CPU profile of
 * each server to perf/profiles/ (open it in Chrome DevTools' Performance tab).
 *
 * Next's preloading of every route after start is off (COLD_NO_PRELOAD, read by next.config.ts), as on Vercel, where
 * it doesn't run: locally it would compete with the first request and make it look ~0.6 s slower than a real one.
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runtimeEnv } from "../servers/env";

const PORT = 3300;
const runs = Number(process.env.COLD_RUNS ?? 5);
const paths = (process.env.COLD_PATHS ?? "/s/00000000-0000-4000-8000-000000000001/conversations,/agency/00000000-0000-4000-8000-000000000001").split(",");
const webDir = fileURLToPath(new URL("../../web", import.meta.url));
const preload = fileURLToPath(new URL("../servers/fetch-preload.mjs", import.meta.url));
const profiles = fileURLToPath(new URL("./profiles", import.meta.url));
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

async function time(path: string) {
  const t0 = performance.now();
  const res = await fetch(`http://127.0.0.1:${PORT}${path}`, { redirect: "manual", headers: process.env.COLD_COOKIE ? { cookie: process.env.COLD_COOKIE } : {} });
  await res.arrayBuffer();
  return { ms: Math.round(performance.now() - t0), status: res.status };
}

async function once() {
  const env = { ...process.env, ...runtimeEnv(preload), PORT: String(PORT), APP_URL: `http://localhost:${PORT}`, COLD_NO_PRELOAD: "1" };
  // COLD_NODE_OPTIONS: extra Node options for the app server only (e.g. a --require hook that times each file).
  if (process.env.COLD_NODE_OPTIONS) env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} ${process.env.COLD_NODE_OPTIONS}`;
  if (process.env.COLD_PROFILE) {
    mkdirSync(profiles, { recursive: true });
    env.NODE_OPTIONS = `${env.NODE_OPTIONS} --cpu-prof --cpu-prof-dir=${profiles}`;
  }
  const started = performance.now();
  const app = spawn("node", ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], { cwd: webDir, env, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise<void>((resolve, reject) => {
    app.stdout.on("data", (d: Buffer) => d.toString().includes("Ready") && resolve());
    app.on("exit", (code) => reject(new Error(`next start exited ${code}`)));
  });
  const ready = Math.round(performance.now() - started);
  const out: Record<string, { first: number; second: number; status: number }> = {};
  for (const p of paths) {
    const a = await time(p);
    const b = await time(p);
    out[p] = { first: a.ms, second: b.ms, status: a.status };
  }
  app.kill("SIGINT");
  await new Promise((r) => app.on("exit", r));
  return { ready, out };
}

const results = [];
for (let i = 0; i < runs; i++) results.push(await once());
console.log(`server ready: median ${median(results.map((r) => r.ready))} ms`);
for (const p of paths) {
  console.log(`${p} (status ${results[0]!.out[p]!.status}): first request median ${median(results.map((r) => r.out[p]!.first))} ms, second ${median(results.map((r) => r.out[p]!.second))} ms; first requests: ${results.map((r) => r.out[p]!.first).join(", ")}`);
}
