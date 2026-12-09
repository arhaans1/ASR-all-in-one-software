import { createHash, randomBytes } from "node:crypto";
import { chromium, expect, test, type APIRequestContext, type FrameLocator, type Page } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

async function connect(page: Page, request: APIRequestContext) {
  const { client_id } = await (await request.post("/api/oauth/register", { data: { client_name: "Claude", redirect_uris: [REDIRECT] } })).json();
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest().toString("base64url");
  let hit: URL | null = null;
  await page.route(`${REDIRECT}**`, (route) => ((hit = new URL(route.request().url())), route.fulfill({ status: 200, body: "ok" })));
  await page.goto(`/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s", resource: "http://localhost/api/mcp" })}`);
  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => hit?.searchParams.get("code") ?? "").not.toBe("");
  const res = await request.post("/api/oauth/token", { form: { grant_type: "authorization_code", code: hit!.searchParams.get("code")!, redirect_uri: REDIRECT, client_id, code_verifier: verifier } });
  const { access_token } = await res.json();
  let id = 0;
  return async <T = Record<string, any>>(name: string, args: Record<string, unknown>): Promise<T> => {
    const r = await request.post("/api/mcp", {
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", authorization: `Bearer ${access_token}` },
      data: { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } },
    });
    const text = await r.text();
    const result = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))!.slice(6)).result as { content: { text: string }[]; isError?: boolean };
    if (result.isError) throw new Error(`${name}: ${result.content[0]!.text}`);
    return JSON.parse(result.content[0]!.text) as T;
  };
}

const decode = (s: string) => JSON.parse(Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as Record<string, string>;

// Pop-up tracking on a client's domain (docs/FUNNELS.md "Speed"): the page comes from the edge cache and gets this visit
// from the server after it loads, and forms.js preloads the pop-up form at the visitor's first move. Whatever the
// order, the submission carries the visit: the page's visitor and session ids, the ad's UTMs and click id, Meta's fbc
// and fbp. A headless browser (an automated test) counts as a robot and gets no visitor id, but keeps the ad's UTMs.
test("a pop-up preloaded while the page's tracker is still loading submits with the visit's tracking", async ({ page, request, baseURL }) => {
  test.setTimeout(180_000);
  const { subAccountId: sub } = await newWorkspace(page, "LateTrk");
  const mcp = await connect(page, request);
  const funnel = await mcp<{ id: string }>("create_paid_vsl_funnel", { sub_account_id: sub, name: unique("Late VSL"), price: "₹99", video_url: "https://cdn.e2e.test/vsl.mp4", book_after_minutes: 10, whatsapp_channel: "none" });
  await mcp("publish_funnel", { sub_account_id: sub, funnel_id: funnel.id, allow_placeholders: true });
  const [row] = await db`select assets->'forms'->>'registration' as form_id from funnels where id = ${funnel.id}`;
  const formId = row!.form_id as string;
  // Like Yash's landing: the client's own HTML page with a pop-up button, on the client's own domain.
  const slug = unique("late-landing");
  const html = `<!doctype html><html><head><title>Get paid clients</title></head><body><h1>Get paid clients</h1><a href="#" data-asr-popup="${formId}">Watch now</a></body></html>`;
  const landing = await mcp<{ id: string }>("create_website_page", { sub_account_id: sub, title: "Landing", slug, html });
  await mcp("publish_page", { sub_account_id: sub, page_id: landing.id });
  const domain = `${unique("lp")}.getpaidclients.test`;
  await mcp("add_domain", { sub_account_id: sub, hostname: domain });
  const AD = `/${slug}?utm_source=pmtest&utm_campaign=late-launch&fbclid=LATECLICK123`;
  // The browser really is on the client's domain (it resolves to this server), so the page's address and the host the
  // server sees agree, as in production.
  const origin = `http://${domain}:${new URL(baseURL!).port}`;
  const browser = await chromium.launch({
    executablePath: process.env.PW_CHROMIUM_PATH || undefined,
    args: [`--host-resolver-rules=MAP ${domain} 127.0.0.1`, `--unsafely-treat-insecure-origin-as-secure=${origin}`],
  });

  const submit = async (form: FrameLocator, email: string) => {
    await form.getByRole("textbox", { name: /^Name/ }).fill("Late Visitor");
    await form.getByRole("textbox", { name: /^WhatsApp number/ }).fill("98450 66666");
    await form.getByRole("textbox", { name: /^Email/ }).fill(email);
    await form.getByRole("checkbox").check();
    await form.getByRole("button", { name: "Continue to payment" }).click();
    return (await eventually(async () => (await db`select s.tracking from form_submissions s join contacts c on c.id = s.contact_id where c.sub_account_id = ${sub} and c.email = ${email}`)[0], "the submission")).tracking as Record<string, string>;
  };

  // 1. The server's answer with this visit is slow (a cold start); the visitor moves at once.
  const ctx = await browser.newContext({ baseURL: origin, viewport: { width: 390, height: 800 } });
  await ctx.route("https://cdn.e2e.test/**", (r) => r.fulfill({ status: 404, body: "" }));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let visitAsked = 0;
  await ctx.route("**/api/track/visit", async (route) => {
    visitAsked++;
    await gate;
    await route.continue();
  });
  const visitor = await ctx.newPage();
  await visitor.goto(AD);
  await expect(visitor.getByRole("heading", { name: "Get paid clients" })).toBeVisible();
  await expect.poll(() => visitAsked).toBe(1);
  await visitor.mouse.move(20, 20);
  // The pop-up waits for the visit before it preloads (so it never starts a second visitor of its own)…
  await visitor.waitForTimeout(800);
  await expect(visitor.locator("[data-asr-overlay] iframe")).toHaveCount(0);
  release();
  // …then loads with it.
  const frameEl = visitor.locator("[data-asr-overlay] iframe");
  await expect(frameEl).toHaveCount(1);
  const pageTrk = await visitor.evaluate(() => (window as unknown as { asrTracking: { data: Record<string, string> } }).asrTracking.data);
  expect(pageTrk).toMatchObject({ utm_source: "pmtest", fbclid: "LATECLICK123", visitor_id: expect.stringMatching(/^[0-9a-f-]{36}$/), session_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  const handed = decode(/#asr_trk=([A-Za-z0-9_-]+)/.exec((await frameEl.getAttribute("src"))!)![1]!);
  expect(handed.visitor_id).toBe(pageTrk.visitor_id);

  await visitor.getByRole("link", { name: "Watch now" }).click();
  const t = await submit(visitor.frameLocator("[data-asr-popup-box] iframe"), `${unique("late")}@gmail.com`);
  expect(t).toMatchObject({ visitor_id: pageTrk.visitor_id, session_id: pageTrk.session_id, utm_source: "pmtest", utm_campaign: "late-launch", fbclid: "LATECLICK123", fbp: pageTrk.fbp });
  expect(t.fbc).toMatch(/^fb\.1\.\d+\.LATECLICK123$/);
  expect(t.event_source_url).toContain(AD);
  // The contact has the visit too (Meta's Conversions API and attribution read it from there).
  const [contact] = await db`select custom_fields as cf from contacts c join form_submissions s on s.contact_id = c.id where c.sub_account_id = ${sub} and s.tracking->>'event_id' = ${t.event_id!}`;
  expect(contact!.cf).toMatchObject({ visitor_id: pageTrk.visitor_id, session_id: pageTrk.session_id, utm_source: "pmtest", fbclid: "LATECLICK123", fbc: t.fbc, fbp: t.fbp });
  await ctx.close();

  // 2. A headless browser (how the 9 Dec retest ran): a robot to the tracker, so no visitor id or cookies, but the
  // submission still has the ad's UTMs and click id from the page's address.
  const bot = await browser.newContext({ baseURL: origin, userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/156.0.8078.4 Safari/537.36" });
  await bot.route("https://cdn.e2e.test/**", (r) => r.fulfill({ status: 404, body: "" }));
  const robot = await bot.newPage();
  await robot.goto(AD);
  await robot.getByRole("link", { name: "Watch now" }).click();
  const b = await submit(robot.frameLocator("[data-asr-popup-box] iframe"), `${unique("headless")}@gmail.com`);
  expect(b.visitor_id).toBeUndefined();
  expect(b).toMatchObject({ utm_source: "pmtest", utm_campaign: "late-launch", fbclid: "LATECLICK123" });
  expect(b.fbc).toMatch(/^fb\.1\.\d+\.LATECLICK123$/);
  await bot.close();
  await browser.close();
});
