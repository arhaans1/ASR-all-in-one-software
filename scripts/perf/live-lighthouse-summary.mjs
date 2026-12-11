// Summarises Lighthouse JSON reports (one per argument) as one line each, plus the run's medians.
// Used by .github/workflows/live-speed.yml; prints Markdown for the job summary.
import { readFileSync } from "node:fs";

const kb = (n) => Math.round(n / 1024);
const rows = [];
for (const file of process.argv.slice(2)) {
  const r = JSON.parse(readFileSync(file, "utf8"));
  const a = r.audits;
  const items = a["network-requests"]?.details?.items ?? [];
  const by = {};
  for (const x of items) by[x.resourceType] = (by[x.resourceType] ?? 0) + (x.transferSize ?? 0);
  const lcpEl = a["largest-contentful-paint-element"]?.details?.items?.[0]?.items?.[0]?.node?.snippet ?? "";
  const host = new URL(r.finalDisplayedUrl ?? r.finalUrl).host;
  const elsewhere = items.filter((x) => /^https?:/.test(x.url) && new URL(x.url).host !== host).map((x) => x.url.slice(0, 90));
  const top = [...items].sort((x, y) => (y.transferSize ?? 0) - (x.transferSize ?? 0)).slice(0, 6).map((x) => `${kb(x.transferSize ?? 0)}KB ${x.url.slice(0, 90)}`);
  rows.push({
    file,
    url: r.finalDisplayedUrl ?? r.finalUrl,
    form: r.configSettings.formFactor,
    perf: Math.round((r.categories.performance?.score ?? 0) * 100),
    ttfb: Math.round(a["server-response-time"]?.numericValue ?? -1),
    fcp: Math.round(a["first-contentful-paint"].numericValue),
    lcp: Math.round(a["largest-contentful-paint"].numericValue),
    tbt: Math.round(a["total-blocking-time"].numericValue),
    cls: Number(a["cumulative-layout-shift"].numericValue.toFixed(3)),
    si: Math.round(a["speed-index"].numericValue),
    totalKB: kb(a["total-byte-weight"].numericValue),
    imageKB: kb(by.Image ?? 0),
    fontKB: kb(by.Font ?? 0),
    scriptKB: kb(by.Script ?? 0),
    docKB: kb(by.Document ?? 0),
    requests: items.length,
    lcpEl: lcpEl.slice(0, 160),
    top,
    elsewhere,
  });
}
const median = (xs) => [...xs].sort((p, q) => p - q)[Math.floor(xs.length / 2)];
console.log("| page | form | perf | TTFB | FCP | LCP | TBT | CLS | total KB | images KB | fonts KB | scripts KB | requests |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const x of rows) console.log(`| ${x.url} | ${x.form} | ${x.perf} | ${x.ttfb} | ${x.fcp} | ${x.lcp} | ${x.tbt} | ${x.cls} | ${x.totalKB} | ${x.imageKB} | ${x.fontKB} | ${x.scriptKB} | ${x.requests} |`);
const groups = {};
for (const x of rows) (groups[`${x.url} ${x.form}`] ??= []).push(x);
console.log("\nMedians:");
for (const [k, xs] of Object.entries(groups)) {
  console.log(`- ${k}: LCP ${median(xs.map((x) => x.lcp))} ms, FCP ${median(xs.map((x) => x.fcp))} ms, TTFB ${median(xs.map((x) => x.ttfb))} ms, total ${median(xs.map((x) => x.totalKB))} KB (images ${median(xs.map((x) => x.imageKB))} KB, fonts ${median(xs.map((x) => x.fontKB))} KB, scripts ${median(xs.map((x) => x.scriptKB))} KB)`);
  console.log(`  - LCP element: \`${xs[0].lcpEl.replace(/`/g, "'")}\``);
  console.log(`  - biggest: ${xs[0].top.join(" · ")}`);
  const others = [...new Set(xs.flatMap((x) => x.elsewhere))];
  console.log(`  - requests to other sites (any run): ${others.length ? others.join(" · ") : "none"}`);
}

// Detail for the median mobile run of each page: where LCP time goes and the request waterfall.
console.log("\nDetail (median mobile run per page):");
for (const [k, xs] of Object.entries(groups)) {
  if (!k.endsWith("mobile")) continue;
  const mid = [...xs].sort((p, q) => p.lcp - q.lcp)[Math.floor(xs.length / 2)];
  const r = JSON.parse(readFileSync(mid.file, "utf8"));
  const a = r.audits;
  const phases = a["lcp-breakdown-insight"]?.details?.items?.[0]?.items ?? a["largest-contentful-paint-element"]?.details?.items?.[1]?.items ?? [];
  console.log(`- ${k} (LCP ${mid.lcp} ms): ${phases.map((p) => `${p.subpart ?? p.phase ?? p.label} ${Math.round(p.duration ?? p.timing ?? 0)} ms`).join(", ")}`);
  const blocking = a["render-blocking-insight"]?.details?.items ?? a["render-blocking-resources"]?.details?.items ?? [];
  if (blocking.length) console.log(`  - render-blocking: ${blocking.map((b) => `${b.url} (${Math.round(b.wastedMs ?? 0)} ms)`).join(" · ")}`);
  for (const x of a["network-requests"]?.details?.items ?? []) {
    console.log(`  - ${Math.round(x.networkRequestTime ?? 0)}–${Math.round(x.networkEndTime ?? 0)} ms ${x.resourceType} ${kb(x.transferSize ?? 0)}KB ${x.priority ?? ""} ${x.url.slice(0, 120)}`);
  }
}
