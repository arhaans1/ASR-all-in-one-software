import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { devices, expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { newWorkspace, pickSlot, unique } from "./helpers";

// The Paid VSL follow-ups, only through the MCP connector and as a visitor (docs/FUNNELS.md "Checkout on your domain",
// "Preview links", docs/FORMS.md "Phone country"): get / publish flag a checkout with no gateway and the checkout says so
// in the funnel's look; the pop-up's phone country is the account's (India), not the visitor's IP country; the Book delay
// has one source of truth; a signed preview link opens the locked watch page without signing in; and the booking page's
// day strip scrolls with arrows on a computer and a phone without running off the card. E2E_SHOTS=<dir> saves screenshots.
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const SHOTS = process.env.E2E_SHOTS;
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
};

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
  const rpc = async (method: string, params: Record<string, unknown>) => {
    const r = await request.post("/api/mcp", {
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", authorization: `Bearer ${access_token}` },
      data: { jsonrpc: "2.0", id: ++id, method, params },
    });
    const text = await r.text();
    return JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))!.slice(6)).result;
  };
  const call = async <T = Record<string, any>>(name: string, args: Record<string, unknown>): Promise<T> => {
    const result = (await rpc("tools/call", { name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    if (result.isError) throw new Error(`${name}: ${result.content[0]!.text}`);
    return JSON.parse(result.content[0]!.text) as T;
  };
  /** The tool names the server lists (what a connector shows once it reloads its tools). */
  const toolNames = async () => ((await rpc("tools/list", {})) as { tools: { name: string }[] }).tools.map((t) => t.name);
  return Object.assign(call, { toolNames });
}

const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
const DAY = /^\w{3}, \d{1,2} \w{3}$/;

test("MCP: Paid VSL follow-ups: gateway warning and themed checkout, +91 pop-up, one Book delay, preview link, day strip", async ({ page, request, browser }) => {
  test.setTimeout(240_000);
  const { subAccountId: sub } = await newWorkspace(page, "Followups");
  const mcp = await connect(page, request);
  // The connector lists the funnel tools (a connector added before they shipped shows them after it reconnects).
  expect(await mcp.toolNames()).toEqual(expect.arrayContaining(["get_preview_link", "get_funnel_look", "set_funnel_look", "update_funnel_step"]));
  const calendar = await mcp<{ id: string }>("create_calendar", { sub_account_id: sub, name: "Strategy call" });
  const created = await mcp("create_paid_vsl_funnel", { sub_account_id: sub, name: unique("GPC"), price: "₹99", video_url: "https://cdn.e2e.test/vsl.mp4", book_after_minutes: 1, whatsapp_channel: "none" });
  const funnelId = created.id as string;
  await mcp("update_paid_vsl_funnel", { sub_account_id: sub, funnel_id: funnelId, calendar_id: calendar.id, player: { heading: "Your training" } });
  await mcp("set_funnel_look", { sub_account_id: sub, funnel_id: funnelId, primary_color: "#b2f64d", style: "dark", background: "#0c1118", surface: "#151c26", text_color: "#f2f5f7", button_radius: 12 });

  // No gateway yet: get_funnel, get_paid_vsl_funnel and publish_funnel all say so.
  const overview = await mcp("get_paid_vsl_funnel", { sub_account_id: sub, funnel_id: funnelId });
  expect(overview.payment.warning).toMatch(/gateway/i);
  expect((await mcp("get_funnel", { sub_account_id: sub, funnel_id: funnelId })).paymentWarning).toMatch(/gateway/i);
  const published = await mcp("publish_funnel", { sub_account_id: sub, funnel_id: funnelId, allow_placeholders: true });
  expect(published).toMatchObject({ status: "published" });
  expect(published.warning).toMatch(/gateway/i);

  // One source of truth for the Book delay: setting the player's number moves the funnel's.
  await mcp("update_paid_vsl_funnel", { sub_account_id: sub, funnel_id: funnelId, player: { unlock_minutes: 3 } });
  const after = await mcp("get_paid_vsl_funnel", { sub_account_id: sub, funnel_id: funnelId });
  expect(after.settings?.bookAfterMinutes ?? after.bookAfterMinutes).toBe(3);
  expect(JSON.stringify(after)).toContain('"effectiveUnlockMinutes":3');
  await mcp("update_paid_vsl_funnel", { sub_account_id: sub, funnel_id: funnelId, book_after_minutes: 1 });
  expect(JSON.stringify(await mcp("get_paid_vsl_funnel", { sub_account_id: sub, funnel_id: funnelId }))).toContain('"effectiveUnlockMinutes":1');

  // The team edits it in one place: the watch page's video section, which saves to the funnel's value. Funnel → Settings
  // only shows it (no second control), and MCP reads the same number.
  await page.goto(`/s/${sub}/pages/${overview.watch.pageId}`);
  const video = page.locator("div.group\\/section").filter({ has: page.getByText("Locked video (paid VSL)", { exact: true }) });
  await video.getByRole("button", { name: "Links, images & items" }).click();
  const sheet = page.getByRole("dialog", { name: "Locked video (paid VSL) settings" });
  const delayField = sheet.getByRole("textbox", { name: "Show the button after (time watched)" });
  await expect(delayField).toHaveValue("1");
  await delayField.fill("20");
  await expect(sheet.locator("[data-book-delay-state]")).toHaveText("Saved: 20 min");
  await shot(page, "admin-1-watch-page-delay");
  await page.keyboard.press("Escape");
  expect(JSON.stringify(await mcp("get_paid_vsl_funnel", { sub_account_id: sub, funnel_id: funnelId }))).toContain('"effectiveUnlockMinutes":20');
  await page.goto(`/s/${sub}/funnels/${funnelId}?tab=settings`);
  await expect(page.locator("[data-book-delay-summary]")).toContainText("20 min");
  await expect(page.getByLabel(/button after/)).toHaveCount(0);
  // Saving the other settings leaves the delay alone.
  await page.getByRole("textbox", { name: "Host name" }).fill("Yash");
  await page.getByRole("button", { name: /^Save/ }).first().click();
  await expect(page.getByText("Funnel settings saved.")).toBeVisible();
  expect((await mcp("get_paid_vsl_funnel", { sub_account_id: sub, funnel_id: funnelId })).settings.bookAfterMinutes).toBe(20);
  await page.goto(`/s/${sub}/pages/${overview.watch.pageId}`);
  await video.getByRole("button", { name: "Links, images & items" }).click();
  await expect(delayField).toHaveValue("20");
  await delayField.fill("1");
  await expect(sheet.locator("[data-book-delay-state]")).toHaveText("Saved: 1 min");
  await page.keyboard.press("Escape");

  const productId = overview.payment.product.id as string;
  const landingPath = new URL(overview.landing.liveUrl).pathname;
  const watchPath = new URL(overview.watch.liveUrl).pathname;
  const bookPath = new URL(overview.booking.liveUrl).pathname;

  // ── A computer in the US ──
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 800 }, extraHTTPHeaders: { "x-vercel-ip-country": "US" } });
  const visitor = await ctx.newPage();
  const errors: string[] = [];
  visitor.on("pageerror", (e) => errors.push(e.message));
  await visitor.route("https://cdn.e2e.test/**", (r) => r.fulfill({ status: 404, body: "" }));

  // The checkout explains it can't take orders, in the funnel's look, and names no gateway.
  await visitor.goto(`/pay/${productId}`);
  await expect(visitor.locator("[data-checkout-unavailable]")).toContainText("Payments aren't set up for this checkout yet");
  await expect(visitor.getByText(/Secure payment by/)).toHaveCount(0);
  expect(await visitor.locator("main").first().evaluate((m) => getComputedStyle(m).backgroundColor)).toBe(rgb("#0c1118"));
  await shot(visitor, "desktop-1-checkout-no-gateway");

  // The form's phone country is the account's (India), though the visitor is in the US.
  await visitor.goto(landingPath);
  await visitor.getByRole("button", { name: /Watch now for ₹99/ }).or(visitor.getByRole("link", { name: /Watch now for ₹99/ })).first().click();
  const countryValue = async () => {
    for (const f of visitor.frames()) {
      const sel = f.locator("select[aria-label=Country]");
      if (await sel.count()) return sel.first().inputValue();
    }
    return null;
  };
  await expect.poll(countryValue, { timeout: 15_000 }).toBe("IN");
  await shot(visitor, "desktop-2-landing-phone-in");

  // Like Yash's funnel: the landing step becomes the client's own HTML page (its stored theme is the default). The
  // checkout still takes the funnel's look (get_funnel_look), not the HTML page's.
  const htmlPage = await mcp<{ id: string }>("create_website_page", { sub_account_id: sub, title: "Own landing", slug: unique("own-landing"), html: "<!doctype html><html><head><title>Own landing</title></head><body><h1>Own landing</h1></body></html>" });
  const landingStep = (await mcp("get_funnel", { sub_account_id: sub, funnel_id: funnelId })).steps[0];
  await mcp("update_funnel_step", { sub_account_id: sub, funnel_id: funnelId, step_id: landingStep.id, page_id: htmlPage.id });
  expect(await mcp("get_funnel_look", { sub_account_id: sub, funnel_id: funnelId })).toMatchObject({ look: { primaryColor: "#b2f64d" }, htmlPages: 1 });

  // Connecting a gateway makes the checkout live, naming that gateway.
  await mcp("connect_payment_gateway", { sub_account_id: sub, provider: "razorpay", key_id: "rzp_test_follow1", key_secret: "e2e_test_secret", webhook_secret: "e2e_webhook_secret" });
  expect((await mcp("get_paid_vsl_funnel", { sub_account_id: sub, funnel_id: funnelId })).payment.warning).toBeNull();
  await visitor.goto(`/pay/${productId}`);
  await expect(visitor.getByText("Secure payment by Razorpay")).toBeVisible();
  await expect(visitor.locator("select[aria-label=Country]").first()).toHaveValue("IN");
  const pay = visitor.getByRole("button", { name: /pay/i }).first();
  expect(await pay.evaluate((b) => getComputedStyle(b).backgroundColor)).toBe(rgb("#b2f64d"));
  await shot(visitor, "desktop-3-checkout-themed");

  // The watch page stays locked for direct visits; a signed preview link opens it (and nothing else) without signing in.
  await visitor.goto(watchPath);
  await expect(visitor.getByRole("button", { name: "Play" })).toHaveCount(0);
  const link = await mcp<{ url: string; kind: string; page: { id: string } }>("get_preview_link", { sub_account_id: sub, funnel_id: funnelId, step: "watch", expires_hours: 2 });
  expect(link.kind).toBe("sections");
  const preview = new URL(link.url);
  const anon = await (await browser.newContext({ viewport: { width: 1366, height: 800 } })).newPage();
  anon.on("pageerror", (e) => errors.push(e.message));
  await anon.route("https://cdn.e2e.test/**", (r) => r.fulfill({ status: 404, body: "" }));
  await anon.goto(preview.pathname + preview.search);
  await expect(anon.getByRole("status")).toContainText("Preview of");
  await expect(anon.getByRole("heading", { name: "Your training" })).toBeVisible();
  await expect(anon.getByRole("button", { name: "Play" })).toBeVisible();
  await shot(anon, "desktop-4-preview-watch");
  await anon.goto(`${preview.pathname}?pt=${encodeURIComponent(preview.searchParams.get("pt")!.slice(0, -2) + "xx")}`);
  await expect(anon.getByRole("heading", { name: "This preview link has expired" })).toBeVisible();
  const checkoutLink = await mcp("get_preview_link", { sub_account_id: sub, funnel_id: funnelId, step: "checkout" });
  expect(checkoutLink).toMatchObject({ kind: "checkout" });
  expect(new URL(checkoutLink.url).pathname).toBe(`/pay/${productId}`);

  // The booking page: the day strip scrolls inside the card with arrows; the last day can be reached and picked.
  const reachLastDay = async (p: Page) => {
    const strip = p.getByRole("group", { name: "Days" });
    const days = strip.getByRole("button", { name: DAY });
    await expect(days.first()).toBeVisible();
    const later = p.getByRole("button", { name: "Later days" });
    await expect(later).toBeVisible();
    await expect(p.getByRole("button", { name: "Earlier days" })).toBeDisabled();
    for (let i = 0; i < 20 && (await later.isEnabled()); i++) {
      await later.click();
      await p.waitForTimeout(350);
    }
    await expect(later).toBeDisabled();
    const s = (await strip.boundingBox())!;
    const last = (await days.last().boundingBox())!;
    expect(last.x).toBeGreaterThanOrEqual(s.x - 1);
    expect(last.x + last.width).toBeLessThanOrEqual(s.x + s.width + 1);
    const card = (await p.locator(".page-card").first().boundingBox())!;
    expect(s.x + s.width).toBeLessThanOrEqual(card.x + card.width + 1);
    await days.last().click();
    await expect(days.last()).toHaveAttribute("aria-pressed", "true");
    await p.getByRole("button", { name: "Earlier days" }).click();
  };
  await visitor.goto(bookPath);
  await reachLastDay(visitor);
  await shot(visitor, "desktop-5-booking-strip");
  await visitor.goto(bookPath);
  await pickSlot(visitor, 0);
  await expect(visitor.locator("select[aria-label=Country]").first()).toHaveValue("IN");
  expect(errors).toEqual([]);

  // ── A phone ──
  const phone = await (await browser.newContext({ ...devices["iPhone 13"], extraHTTPHeaders: { "x-vercel-ip-country": "US" } })).newPage();
  phone.on("pageerror", (e) => errors.push(e.message));
  await phone.route("https://cdn.e2e.test/**", (r) => r.fulfill({ status: 404, body: "" }));
  const fits = () => phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  await phone.goto(bookPath);
  expect(await fits()).toBe(true);
  await shot(phone, "phone-1-booking-strip");
  await reachLastDay(phone);
  expect(await fits()).toBe(true);
  await shot(phone, "phone-2-booking-last-day");
  await phone.goto(`/pay/${productId}`);
  expect(await fits()).toBe(true);
  await expect(phone.getByText("Secure payment by Razorpay")).toBeVisible();
  await shot(phone, "phone-3-checkout");
  await phone.goto(preview.pathname + preview.search);
  await expect(phone.getByRole("button", { name: "Play" })).toBeVisible();
  expect(await fits()).toBe(true);
  await shot(phone, "phone-4-preview-watch");
  expect(errors).toEqual([]);
});
