// A short, modest burst of simultaneous visits to live public test pages (never client pages), from outside.
// Prints, per phase: requests, errors, p50 / p95 / max time to first byte and total time, and the edge cache results.
//
// Env:
//   BASE      e.g. https://crm.asrmediapro.com/p/<test account id>
//   CACHED    space-separated slugs served from the edge cache (section pages)
//   UNCACHED  space-separated slugs rendered on every visit (website/HTML pages on the app's address)
//   PHASES    comma-separated: first,burst,sustain,uncached (default: all) or purge (one burst right after a purge)
//   MAX_CONC  hard cap on simultaneous requests (default 300)
//   MAX_REQUESTS  hard cap on requests for the whole run (default 3000)
//
// Modest by construction: visitors in the timed phases wait about a second between pages, as people do (a visitor that asks
// again the moment a cached page arrives sends thousands a second: one run once sent 156,000 in 20 s and Vercel's DDoS
// protection blocked it); the run never sends more than MAX_REQUESTS; and it stops at the first 403 or 429 (a firewall
// or rate limit). A phase also stops early when more than 2% of its requests fail or its p95 passes 8 s.
import https from "node:https";

const BASE = process.env.BASE?.replace(/\/$/, "");
const CACHED = (process.env.CACHED ?? "").split(/\s+/).filter(Boolean);
const UNCACHED = (process.env.UNCACHED ?? "").split(/\s+/).filter(Boolean);
const PHASES = (process.env.PHASES ?? "first,burst,sustain,uncached").split(",");
const MAX_CONC = Number(process.env.MAX_CONC ?? 300);
const MAX_REQUESTS = Number(process.env.MAX_REQUESTS ?? 3000);
let sent = 0;
let blocked = false;
const canSend = () => !blocked && sent < MAX_REQUESTS;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
if (!BASE) throw new Error("BASE is required");

const agent = new https.Agent({ keepAlive: true, maxSockets: MAX_CONC });

function get(url) {
  sent++;
  return new Promise((resolve) => {
    const start = performance.now();
    const req = https.get(url, { agent, headers: { "user-agent": "ASR-load-test", "accept-encoding": "gzip, br", accept: "text/html" } }, (res) => {
      const ttfb = performance.now() - start;
      let bytes = 0;
      res.on("data", (chunk) => (bytes += chunk.length));
      if (res.statusCode === 403 || res.statusCode === 429) blocked = true;
      res.on("end", () =>
        resolve({
          url,
          status: res.statusCode,
          ttfb,
          total: performance.now() - start,
          bytes,
          cache: String(res.headers["x-vercel-cache"] ?? "-"),
          id: String(res.headers["x-vercel-id"] ?? ""),
        }),
      );
      res.on("error", (error) => resolve({ url, status: 0, ttfb, total: performance.now() - start, bytes, cache: "-", id: "", error: error.message }));
    });
    req.setTimeout(30_000, () => req.destroy(new Error("timeout")));
    req.on("error", (error) => resolve({ url, status: 0, ttfb: performance.now() - start, total: performance.now() - start, bytes: 0, cache: "-", id: "", error: error.message }));
  });
}

const pct = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] : 0);
const ms = (n) => `${Math.round(n)} ms`;

function report(name, results, seconds) {
  const ok = results.filter((r) => r.status >= 200 && r.status < 400);
  const failed = results.length - ok.length;
  const ttfb = ok.map((r) => r.ttfb).sort((a, b) => a - b);
  const total = ok.map((r) => r.total).sort((a, b) => a - b);
  const caches = {};
  for (const r of results) caches[r.cache] = (caches[r.cache] ?? 0) + 1;
  const statuses = {};
  for (const r of results) statuses[r.status] = (statuses[r.status] ?? 0) + 1;
  const regions = {};
  for (const r of results) {
    const edge = r.id.split("::")[0] || "-";
    regions[edge] = (regions[edge] ?? 0) + 1;
  }
  const line = {
    phase: name,
    requests: results.length,
    perSecond: seconds ? Math.round(results.length / seconds) : undefined,
    errors: failed,
    errorRate: `${((failed / Math.max(1, results.length)) * 100).toFixed(2)}%`,
    ttfb: { p50: ms(pct(ttfb, 50)), p95: ms(pct(ttfb, 95)), max: ms(ttfb.at(-1) ?? 0) },
    total: { p50: ms(pct(total, 50)), p95: ms(pct(total, 95)), max: ms(total.at(-1) ?? 0) },
    cache: caches,
    status: statuses,
    edge: regions,
    kb: Math.round((ok[0]?.bytes ?? 0) / 1024),
  };
  console.log(JSON.stringify(line));
  const errs = results.filter((r) => r.error).slice(0, 3);
  if (errs.length) console.log("  sample errors:", errs.map((r) => `${r.url} ${r.error}`).join(" | "));
  return { failedRate: failed / Math.max(1, results.length), p95: pct(ttfb, 95) };
}

/** All at once: every url in the list, `copies` times, fired together (capped at MAX_CONC in flight). */
async function burst(name, urls, copies) {
  const list = [];
  for (let c = 0; c < copies; c++) list.push(...urls);
  const start = performance.now();
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(MAX_CONC, list.length) }, async () => {
      while (next < list.length && canSend()) results.push(await get(list[next++]));
    }),
  );
  return report(name, results, (performance.now() - start) / 1000);
}

/** `conc` visitors each opening a random page about once a second (1–1.5 s apart) for `seconds`. */
async function sustain(name, urls, conc, seconds) {
  const results = [];
  const end = performance.now() + seconds * 1000;
  const start = performance.now();
  await Promise.all(
    Array.from({ length: Math.min(conc, MAX_CONC) }, async () => {
      await sleep(Math.random() * 1000); // visitors arrive spread over the first second, not all on the same tick
      while (performance.now() < end && canSend()) {
        const started = performance.now();
        results.push(await get(urls[Math.floor(Math.random() * urls.length)]));
        await sleep(Math.max(0, 1000 + Math.random() * 500 - (performance.now() - started)));
      }
    }),
  );
  return report(name, results, (performance.now() - start) / 1000);
}

const cachedUrls = CACHED.map((s) => `${BASE}/${s}`);
const uncachedUrls = UNCACHED.map((s) => `${BASE}/${s}`);
const tooMuch = (r) => r.failedRate > 0.02 || r.p95 > 8000 || !canSend();

console.log(`base ${BASE}: ${cachedUrls.length} cached pages, ${uncachedUrls.length} rendered per visit; at most ${MAX_CONC} at once, ${MAX_REQUESTS} in all`);

// Nothing runs unless a test page of each kind answers 200 (a wrong address would only make a burst of 404s).
for (const url of [cachedUrls.at(-1), uncachedUrls.at(-1)].filter(Boolean)) {
  const r = await get(url);
  console.log(`check ${url}: HTTP ${r.status}, ${r.cache}, ${Math.round(r.ttfb)} ms, ${r.bytes} B`);
  if (r.status !== 200) {
    console.log("a test page didn't answer 200: stopping before any burst");
    process.exit(1);
  }
}

if (PHASES.includes("purge")) {
  // Right after an update purged the account's pages: every cached page once, then again, all at once.
  await burst("after purge: each cached page x3 at once", cachedUrls, 3);
  await burst("after purge: again (should be cached now)", cachedUrls, 3);
}
if (PHASES.includes("first")) {
  // First visits: every page once, all at the same moment (cached pages haven't been asked for yet).
  await burst("first visits: all pages at once", [...cachedUrls, ...uncachedUrls], 1);
}
if (PHASES.includes("burst") && cachedUrls.length && canSend()) {
  await burst("cached pages: 300 at the same moment", cachedUrls, Math.ceil(300 / cachedUrls.length));
}
if (PHASES.includes("sustain") && cachedUrls.length && canSend()) {
  await sustain("cached pages: 100 visitors for 20 s (a page a second each)", cachedUrls, 100, 20);
}
if (PHASES.includes("uncached") && uncachedUrls.length) {
  for (const conc of [10, 25, 50]) {
    if (!canSend()) break;
    const r = await sustain(`rendered per visit: ${conc} visitors for 10 s (a page a second each)`, uncachedUrls, conc, 10);
    if (tooMuch(r)) {
      console.log(`stopping the per-visit ramp at ${conc}: errors or p95 too high`);
      break;
    }
  }
}
console.log(`sent ${sent} requests in all${blocked ? "; stopped at a 403/429 (firewall or rate limit)" : ""}`);
agent.destroy();
if (blocked) process.exitCode = 2;
