// First and repeat visit of each page in one browser (a Lighthouse user flow): the second load keeps the browser cache,
// as when a visitor comes back. Mobile (simulated slow 4G) and desktop, RUNS pairs each, a fresh browser per pair.
// Used by .github/workflows/live-speed.yml; prints Markdown for the job summary and saves each flow's JSON in OUT_DIR.
// Needs lighthouse (with its puppeteer-core) installed next to it and CHROME_PATH pointing at a Chrome binary.
import { mkdirSync, writeFileSync } from "node:fs";
import puppeteer from "puppeteer-core";
import { startFlow } from "lighthouse";
import desktopConfig from "lighthouse/core/config/desktop-config.js";

const urls = process.argv.slice(2);
const runs = Number(process.env.RUNS ?? 3);
const out = process.env.OUT_DIR ?? "lh-repeat";
mkdirSync(out, { recursive: true });

const kb = (n) => Math.round(n / 1024);
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)];
const measure = (lhr) => {
  const a = lhr.audits;
  const items = a["network-requests"]?.details?.items ?? [];
  return {
    fcp: Math.round(a["first-contentful-paint"].numericValue),
    lcp: Math.round(a["largest-contentful-paint"].numericValue),
    ttfb: Math.round(a["server-response-time"]?.numericValue ?? -1),
    // Bytes over the network: a file the browser already has counts 0.
    kb: kb(a["total-byte-weight"].numericValue),
    requests: items.length,
    fromCache: items.filter((x) => (x.transferSize ?? 0) === 0 && /^https?:/.test(x.url)).length,
  };
};

const rows = [];
for (const url of urls) {
  for (const form of ["mobile", "desktop"]) {
    for (let i = 1; i <= runs; i++) {
      const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH, headless: true, args: ["--no-sandbox"] });
      try {
        const page = await browser.newPage();
        const flow = await startFlow(page, { config: form === "desktop" ? desktopConfig : undefined, flags: { onlyCategories: ["performance"] } });
        await flow.navigate(url, { name: "first visit" });
        await flow.navigate(url, { name: "repeat visit", disableStorageReset: true });
        const result = await flow.createFlowResult();
        const slug = url.replace(/^https?:\/\//, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/-$/, "");
        writeFileSync(`${out}/${slug}-${form}-${i}.json`, JSON.stringify(result));
        const [first, repeat] = result.steps.map((s) => measure(s.lhr));
        rows.push({ url, form, first, repeat });
      } catch (e) {
        console.error(`${url} ${form} run ${i} failed: ${e instanceof Error ? e.message : e}`);
      } finally {
        await browser.close();
      }
    }
  }
}

const cell = (m) => `${m.lcp} | ${m.fcp} | ${m.kb} KB | ${m.requests} (${m.fromCache} cached)`;
console.log("| page | form | first LCP | first FCP | first bytes | first requests | repeat LCP | repeat FCP | repeat bytes | repeat requests |");
console.log("|---|---|---|---|---|---|---|---|---|---|");
for (const r of rows) console.log(`| ${r.url} | ${r.form} | ${cell(r.first)} | ${cell(r.repeat)} |`);
console.log("\nMedians (first visit → repeat visit):");
for (const url of urls) {
  for (const form of ["mobile", "desktop"]) {
    const set = rows.filter((r) => r.url === url && r.form === form);
    if (!set.length) continue;
    const m = (side, key) => median(set.map((r) => r[side][key]));
    console.log(`- ${url} ${form}: LCP ${m("first", "lcp")} → ${m("repeat", "lcp")} ms, FCP ${m("first", "fcp")} → ${m("repeat", "fcp")} ms, bytes ${m("first", "kb")} → ${m("repeat", "kb")} KB (${set.length} runs)`);
  }
}
