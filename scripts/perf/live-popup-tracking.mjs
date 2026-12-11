// Live pop-up tracking check (docs/FUNNELS.md "Speed"): does a pop-up submission carry the visit? Run from a GitHub
// runner (.github/workflows/live-popup.yml) against production. Two parts:
//
// A. A client's real landing page with an HTML pop-up (data-asr-popup → our form in a frame). Nothing is submitted:
//    every request that could save anything (the form's submit, its analytics, page views) is stopped inside the
//    browser, and the submit's body (what the server would have stored) is printed and checked instead. Only the
//    page's visit (/api/track/visit, which gives the visitor id) goes out.
// B. A test account's page with a section pop-up: a real submission, with the test phone and an Amazon SES simulator
//    address (no real inbox). The workflow prints the run's campaign name; the stored row is then read from the database.
//
// Each visit arrives as if from a Meta ad: UTMs, fbclid and Facebook's referrer. Needs CHROME_PATH and playwright-core.
import { chromium } from "playwright-core";

const RUN = process.env.RUN_TAG || String(Date.now());
const A_URL = process.env.A_URL || "";
const B_URL = process.env.B_URL || "";
const REFERER = "https://l.facebook.com/";
const UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36";
const TEST_PHONE = process.env.TEST_PHONE || "";
const TEST_EMAIL = process.env.TEST_EMAIL || "";

const ad = (url, part) => {
  const u = new URL(url);
  u.searchParams.set("utm_source", "asr_livecheck");
  u.searchParams.set("utm_medium", "paid");
  u.searchParams.set("utm_campaign", `popup_${part}_${RUN}`);
  u.searchParams.set("utm_content", "livecheck");
  u.searchParams.set("fbclid", `LIVECHECK${part.toUpperCase()}${RUN}`);
  return u.href;
};

let failed = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? `: ${detail}` : ""}`);
};
const UUID = /^[0-9a-f-]{36}$/;

async function fill(form, phone, email) {
  await form.getByRole("textbox", { name: /^Name/ }).fill("Live Check");
  await form.getByRole("textbox", { name: /^WhatsApp number/ }).fill(phone);
  await form.getByRole("textbox", { name: /^Email/ }).fill(email);
  await form.getByRole("checkbox").first().check();
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });

if (A_URL) {
  console.log(`\n## A. HTML pop-up, submit stopped in the browser: ${A_URL}`);
  const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  let body = null;
  const stopped = [];
  // Only the page's visit goes out; every other POST (and every beacon) is stopped here.
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    const { hostname, pathname: path } = new URL(req.url());
    // Meta's Pixel hits (PageView and the rest) never reach the client's Pixel either.
    if (/(^|\.)facebook\.com$/.test(hostname) && path.startsWith("/tr")) return route.fulfill({ status: 204, body: "" });
    if (req.method() === "GET" || req.method() === "HEAD" || req.method() === "OPTIONS") return route.continue();
    if (path === "/api/track/visit") return route.continue();
    if (/^\/api\/forms\/[0-9a-f-]{36}\/check$/.test(path)) return route.continue();
    stopped.push(`${req.method()} ${path}`);
    if (/\/api\/forms\/[0-9a-f-]{36}\/(submit|headless)$/.test(path)) {
      body = req.postDataJSON();
      return route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ ok: false, error: "Stopped by the live check (not saved)." }) });
    }
    return route.fulfill({ status: 204, body: "" });
  });
  const page = await ctx.newPage();
  const url = ad(A_URL, "a");
  await page.goto(url, { referer: REFERER, waitUntil: "load" });
  await page.waitForFunction(() => window.asrTracking && !window.asrTracking.pending && window.asrTracking.data && window.asrTracking.data.visitor_id, null, { timeout: 15000 }).catch(() => {});
  const pageTrk = await page.evaluate(() => (window.asrTracking && window.asrTracking.data) || {});
  console.log(`page tracking: visitor_id ${pageTrk.visitor_id ? "yes" : "no"}, session_id ${pageTrk.session_id ? "yes" : "no"}, fbp ${pageTrk.fbp ? "yes" : "no"}, fbc ${pageTrk.fbc || "-"}, utm_campaign ${pageTrk.utm_campaign || "-"}`);
  await page.locator("[data-asr-popup]:visible").first().click();
  const form = page.frameLocator("[data-asr-popup-box] iframe");
  await form.getByRole("button", { name: /Continue|Submit|Next/ }).first().waitFor({ timeout: 20000 });
  await fill(form, "98337 78712", `success+popup-a-${RUN}@simulator.amazonses.com`);
  await form.getByRole("button", { name: /Continue to payment|Submit/ }).first().click();
  for (let i = 0; i < 40 && !body; i++) await page.waitForTimeout(250);
  console.log(`stopped in the browser: ${[...new Set(stopped)].join(", ") || "nothing"}`);
  check("A: the submit was stopped before it left the browser", !!body);
  if (body) {
    const t = body.tracking || {};
    const m = body.meta || {};
    console.log(`would have sent: tracking keys ${Object.keys(t).sort().join(", ")}; meta ${JSON.stringify(m)}`);
    check("A: visitor_id is the page's", UUID.test(t.visitor_id || "") && t.visitor_id === pageTrk.visitor_id, t.visitor_id);
    check("A: session_id is the page's", UUID.test(t.session_id || "") && t.session_id === pageTrk.session_id, t.session_id);
    check("A: fbp", /^fb\.1\.\d+\.\d+$/.test(t.fbp || ""), t.fbp);
    check("A: fbc from the fbclid", new RegExp(`^fb\\.1\\.\\d+\\.LIVECHECKA${RUN}$`).test(t.fbc || ""), t.fbc);
    check("A: fbclid", t.fbclid === `LIVECHECKA${RUN}`, t.fbclid);
    check("A: UTMs", t.utm_source === "asr_livecheck" && t.utm_medium === "paid" && t.utm_campaign === `popup_a_${RUN}` && t.utm_content === "livecheck", `${t.utm_source}/${t.utm_medium}/${t.utm_campaign}/${t.utm_content}`);
    check("A: the page's address (event_source_url), not the frame's", (t.event_source_url || "").startsWith(url.split("?")[0]) && !/\/f\/|asr_trk/.test(t.event_source_url || ""), t.event_source_url);
    check("A: landing page", (t.landing_page_url || "").includes(`popup_a_${RUN}`), t.landing_page_url);
    check("A: referrer is Facebook's (meta.referrer)", m.referrer === REFERER, m.referrer);
    check("A: first referrer (tracking.initial_referrer)", t.initial_referrer === REFERER, t.initial_referrer);
    check("A: page (meta.page) is the landing page", (m.page || "").startsWith(url.split("?")[0]) && !/\/f\//.test(m.page || ""), m.page);
  }
  await ctx.close();
}

if (B_URL) {
  console.log(`\n## B. Section pop-up on a test account, real submission: ${B_URL}`);
  if (!TEST_PHONE || !TEST_EMAIL) throw new Error("TEST_PHONE and TEST_EMAIL are needed for part B");
  const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const url = ad(B_URL, "b");
  await page.goto(url, { referer: REFERER, waitUntil: "load" });
  await page.waitForFunction(() => window.asrTracking && !window.asrTracking.pending && window.asrTracking.data && window.asrTracking.data.visitor_id, null, { timeout: 15000 }).catch(() => {});
  const pageTrk = await page.evaluate(() => (window.asrTracking && window.asrTracking.data) || {});
  console.log(`page tracking: visitor_id ${pageTrk.visitor_id || "-"}, session_id ${pageTrk.session_id || "-"}, fbp ${pageTrk.fbp || "-"}, fbc ${pageTrk.fbc || "-"}`);
  // "#popup" buttons render as <button> (page-renderer.tsx); plain "#popup" links open it too.
  await page.getByRole("button", { name: /^Watch now/ }).or(page.locator('a[href="#popup"]')).first().click();
  const sheet = page.locator("[data-asr-popup-shell]");
  await sheet.getByRole("button", { name: /Continue to payment|Submit|Next/ }).first().waitFor({ timeout: 20000 });
  await fill(sheet, TEST_PHONE, TEST_EMAIL);
  let submitted = null;
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/api\/forms\/[0-9a-f-]{36}\/submit$/.test(new URL(r.url()).pathname)) submitted = r.postDataJSON();
  });
  await sheet.getByRole("button", { name: /Continue to payment|Submit/ }).first().click();
  await page.waitForURL(/\/pay\/[0-9a-f-]{36}/, { timeout: 30000 }).catch(() => {});
  console.log(`after submit: ${page.url().split("?")[0]}`);
  check("B: the submission went through to the checkout", /\/pay\/[0-9a-f-]{36}/.test(page.url()));
  if (submitted) {
    const t = submitted.tracking || {};
    console.log(`sent: tracking keys ${Object.keys(t).sort().join(", ")}; meta ${JSON.stringify(submitted.meta || {})}`);
  }
  console.log(`RUN_TAG=${RUN} visitor_id=${pageTrk.visitor_id || ""} session_id=${pageTrk.session_id || ""} fbp=${pageTrk.fbp || ""}`);
  await ctx.close();
}

await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
