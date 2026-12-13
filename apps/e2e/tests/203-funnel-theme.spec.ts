import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { devices, expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { newWorkspace, pickSlot, unique } from "./helpers";

// A Paid VSL funnel given a client's own HTML landing page and one theme, only through the MCP connector (as Claude
// would): create_website_page → update_funnel_step page_id (the page takes over the landing step's address) →
// set_funnel_look with theme tokens. Then a visitor, on a computer and on a phone: the HTML page's button opens the
// funnel's form as a pop-up in the page's look (box colour, corners, heading font, gradient button), the form hands
// off to the ₹99 checkout as before, and the watch page, the booking calendar and the thank-you page it goes on to take
// the same colours, gradient buttons and corners. E2E_SHOTS=<dir> saves screenshots of each step.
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
  return async <T = Record<string, any>>(name: string, args: Record<string, unknown>): Promise<T> => {
    const r = await request.post("/api/mcp", {
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", authorization: `Bearer ${access_token}` },
      data: { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } },
    });
    const text = await r.text();
    const body = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))!.slice(6));
    const result = body.result as { content: { text: string }[]; isError?: boolean };
    if (result.isError) throw new Error(`${name}: ${result.content[0]!.text}`);
    return JSON.parse(result.content[0]!.text) as T;
  };
}

/** The client's own page: their fonts and colours, and a button that opens the funnel's form. */
const design = (formId: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Get clients in dollars</title>
<style>
:root{--accent:#2f8f12;--accent-deep:#1f6d0a;--dark:#0c1118;--ink:#1c232b}
body{margin:0;font-family:'DM Sans',Arial,sans-serif;color:var(--ink);background:#fbfaf5}
.hero{max-width:960px;margin:0 auto;padding:56px 20px}
h1{color:var(--dark);font-size:clamp(32px,5vw,56px);letter-spacing:-.04em;line-height:1.1;margin:0 0 20px}
.btn{display:inline-block;padding:18px 30px;border-radius:12px;color:#fff;font-weight:800;text-decoration:none;background:linear-gradient(120deg,var(--accent),var(--accent-deep))}
</style></head><body>
<section class="hero">
  <h1>Learn the 5-Step Method for $3,000/Month US Clients</h1>
  <p>Watch the training today for ₹99.</p>
  <a class="btn js-cta" href="#offer" data-asr-popup="${formId}" data-asr-popup-title="The 5-Step Method" data-asr-popup-price="99">YES! Watch the Training for ₹99 →</a>
</section>
<section id="offer" class="hero"><p>Everything you get for ₹99.</p></section>
</body></html>`;

const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;
const LOOK = { background: "#fbfaf5", surface: "#f6faf3", text: "#1c232b", heading: "#0c1118", border: "#d9dde1", accent2: "#1f6d0a", buttonText: "#ffffff" };

test("MCP: a funnel themed from the client's HTML page: pop-up, checkout hand-off, watch and booking pages match", async ({ page, request, browser }) => {
  test.setTimeout(240_000);
  const { subAccountId: sub } = await newWorkspace(page, "Theme");
  const mcp = await connect(page, request);
  await mcp("connect_payment_gateway", { sub_account_id: sub, provider: "razorpay", key_id: "rzp_test_theme1", key_secret: "e2e_test_secret", webhook_secret: "e2e_webhook_secret" });
  const calendar = await mcp<{ id: string }>("create_calendar", { sub_account_id: sub, name: "Strategy call" });
  const created = await mcp("create_paid_vsl_funnel", { sub_account_id: sub, name: unique("GPC"), price: "₹99", video_url: "https://cdn.e2e.test/vsl.mp4", book_after_minutes: 1, whatsapp_channel: "none" });
  const funnelId = created.id as string;
  await mcp("update_paid_vsl_funnel", { sub_account_id: sub, funnel_id: funnelId, calendar_id: calendar.id, player: { heading: "Your training" } });
  const before = await mcp("get_paid_vsl_funnel", { sub_account_id: sub, funnel_id: funnelId });
  const formId = before.form.id as string;
  const landingPath = new URL(before.landing.liveUrl).pathname;

  // The client's HTML page becomes the landing step, at the same address.
  const html = await mcp<{ id: string }>("create_website_page", { sub_account_id: sub, title: "GPC design", slug: unique("gpc-design"), html: design(formId) });
  const steps = (await mcp<{ steps: { id: string; position: number }[] }>("list_funnel_steps", { sub_account_id: sub, funnel_id: funnelId })).steps;
  const swapped = await mcp("update_funnel_step", { sub_account_id: sub, funnel_id: funnelId, step_id: steps[0]!.id, page_id: html.id });
  expect(swapped.replaced).toMatchObject({ pageId: html.id, slug: before.landing.slug, previousSlug: `${before.landing.slug}-old` });
  expect(swapped.replaced.forms).toEqual([{ formId, shownOnNewPage: true }]);
  const overview = await mcp("get_paid_vsl_funnel", { sub_account_id: sub, funnel_id: funnelId });
  expect(overview.landing).toMatchObject({ pageId: html.id, kind: "html", popup: { formId, wired: true } });

  // One look for every other step and the form.
  const look = await mcp("set_funnel_look", {
    sub_account_id: sub,
    funnel_id: funnelId,
    primary_color: "#2f8f12",
    style: "light",
    heading_font: "Fraunces",
    body_font: "DM Sans",
    background: LOOK.background,
    surface: LOOK.surface,
    text_color: LOOK.text,
    heading_color: LOOK.heading,
    border_color: LOOK.border,
    accent_2: LOOK.accent2,
    button_text: LOOK.buttonText,
    radius: 18,
    button_radius: 12,
  });
  expect(look).toMatchObject({ updatedPages: 3, skippedHtmlPages: 1, updatedForms: 1 });
  expect(await mcp("get_funnel_look", { sub_account_id: sub, funnel_id: funnelId })).toMatchObject({ look: { primaryColor: "#2f8f12", headingFont: "Fraunces", tokens: { surface: LOOK.surface, accent2: LOOK.accent2, radius: 18, buttonRadius: 12 } }, forms: 1 });
  expect((await mcp("publish_funnel", { sub_account_id: sub, funnel_id: funnelId, allow_placeholders: true })).status).toBe("published");
  const watchPath = new URL(overview.watch.liveUrl).pathname;
  const bookPath = new URL(overview.booking.liveUrl).pathname;
  const funnel = await mcp<{ steps: { key: string; liveUrl: string | null }[] }>("get_funnel", { sub_account_id: sub, funnel_id: funnelId });
  const confirmedPath = new URL(funnel.steps.find((s) => s.key === "confirmation")!.liveUrl!).pathname;

  // ── A computer ──
  const visitor = await (await browser.newContext({ viewport: { width: 1366, height: 800 } })).newPage();
  const errors: string[] = [];
  visitor.on("pageerror", (e) => errors.push(e.message));
  await visitor.route("https://cdn.e2e.test/**", (r) => r.fulfill({ status: 404, body: "" }));
  await visitor.goto(landingPath);
  await expect(visitor.getByRole("heading", { name: /5-Step Method/ })).toBeVisible();
  await shot(visitor, "desktop-1-landing");
  await visitor.getByRole("link", { name: /Watch the Training for ₹99/ }).click();
  const box = visitor.locator("[data-asr-popup-box]");
  await expect(box.getByRole("heading", { name: "The 5-Step Method" })).toBeVisible();
  await expect(box.getByText("Get The 5-Step Method for ₹99")).toBeVisible();
  const form = box.frameLocator("iframe");
  const submit = form.getByRole("button", { name: "Continue to payment" });
  await expect(submit).toBeVisible();
  // The box takes the form's look: the surface colour, corners a little rounder than the inputs, the heading font.
  await expect.poll(() => box.evaluate((b) => getComputedStyle(b).backgroundColor)).toBe(rgb(LOOK.surface));
  await expect.poll(() => box.evaluate((b) => getComputedStyle(b).borderRadius)).toBe("20px");
  expect(await box.getByRole("heading", { name: "The 5-Step Method" }).evaluate((h) => getComputedStyle(h).fontFamily)).toContain("Fraunces");
  expect(await submit.evaluate((b) => getComputedStyle(b).backgroundImage)).toContain("linear-gradient");
  expect(await submit.evaluate((b) => getComputedStyle(b).borderRadius)).toBe("12px");
  await shot(visitor, "desktop-2-popup");

  // The hand-off is unchanged: the form sends people to the checkout, then the watch page.
  const email = `${unique("asha")}@gmail.com`;
  await form.getByRole("textbox", { name: /^Name/ }).fill("Asha Rao");
  await form.getByRole("textbox", { name: /^WhatsApp number/ }).fill("98450 66666");
  await form.getByRole("textbox", { name: /^Email/ }).fill(email);
  await form.getByRole("checkbox").check();
  await submit.click();
  await visitor.waitForURL(/\/pay\/[0-9a-f-]{36}/, { timeout: 30_000 });
  const fillIfEmpty = async (label: RegExp, value: string) => {
    const field = visitor.getByLabel(label).first();
    if (!(await field.inputValue())) await field.fill(value);
  };
  await fillIfEmpty(/name/i, "Asha Rao");
  await fillIfEmpty(/email/i, email);
  await fillIfEmpty(/phone|whatsapp/i, "98450 66666");
  await visitor.getByRole("button", { name: /pay/i }).first().click();
  await visitor.waitForURL(/localhost:4010\/rzp\//);
  await visitor.getByRole("link", { name: "Pay now" }).click();
  await visitor.waitForURL((u) => u.pathname === watchPath, { timeout: 30_000 });

  // The watch page: same background, heading colour and card corners; the player is still locked to play / pause.
  await expect(visitor.getByRole("heading", { name: "Your training" })).toBeVisible();
  await expect(visitor.getByRole("button", { name: "Play" })).toBeVisible();
  await expect(visitor.locator("input[type=range]")).toHaveCount(0);
  const root = visitor.locator('[style*="--card-r"]').first();
  expect(await root.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe(rgb(LOOK.background));
  expect(await visitor.getByRole("heading", { name: "Your training" }).evaluate((h) => getComputedStyle(h).color)).toBe(rgb(LOOK.heading));
  expect(await visitor.getByRole("button", { name: "Play" }).evaluate((b) => getComputedStyle(b.closest('[class*="--card-r"]') ?? b).borderRadius)).toBe("18px");
  await shot(visitor, "desktop-3-watch");

  // The booking page and its confirmation: gradient buttons with the page's button corners, the surface on the card.
  await visitor.goto(bookPath);
  await pickSlot(visitor, 0);
  const confirm = visitor.getByRole("button", { name: "Confirm booking" });
  expect(await confirm.evaluate((b) => getComputedStyle(b).backgroundImage)).toContain("linear-gradient");
  expect(await confirm.evaluate((b) => getComputedStyle(b).borderRadius)).toBe("12px");
  expect(await confirm.evaluate((b) => getComputedStyle(b).color)).toBe(rgb(LOOK.buttonText));
  const card = visitor.locator(".page-card").first();
  expect(await card.evaluate((c) => getComputedStyle(c).backgroundColor)).toBe(rgb(LOOK.surface));
  expect(await card.evaluate((c) => getComputedStyle(c).borderRadius)).toBe("18px");
  await shot(visitor, "desktop-4-booking");
  await visitor.getByLabel("Your name").fill("Asha Rao");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByLabel("Phone (WhatsApp)").fill("98450 66666");
  await confirm.click();

  // Booked: straight on to the funnel's next step, its thank-you page, which takes the look too.
  await visitor.waitForURL(new RegExp(`${confirmedPath}\\?asr_booked=\\d+-\\d+`));
  await expect(visitor.getByText("You're booked!")).toHaveCount(0);
  await expect(visitor.locator("[data-booked-time]").getByText("Your booking")).toBeVisible();
  const thanks = visitor.locator('[style*="--card-r"]').first();
  expect(await thanks.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe(rgb(LOOK.background));
  expect(await visitor.getByRole("heading").first().evaluate((h) => getComputedStyle(h).color)).toBe(rgb(LOOK.heading));
  await shot(visitor, "desktop-6-thank-you");
  expect(errors).toEqual([]);

  // ── A phone ──
  const phone = await (await browser.newContext({ ...devices["iPhone 13"] })).newPage();
  phone.on("pageerror", (e) => errors.push(e.message));
  await phone.route("https://cdn.e2e.test/**", (r) => r.fulfill({ status: 404, body: "" }));
  const fits = () => phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  await phone.goto(landingPath);
  expect(await fits()).toBe(true);
  await shot(phone, "phone-1-landing");
  await phone.getByRole("link", { name: /Watch the Training for ₹99/ }).click();
  const pbox = phone.locator("[data-asr-popup-box]");
  await expect(pbox.frameLocator("iframe").getByRole("button", { name: "Continue to payment" })).toBeVisible();
  const r = await pbox.boundingBox();
  expect(r!.x).toBeGreaterThanOrEqual(0);
  expect(r!.x + r!.width).toBeLessThanOrEqual(phone.viewportSize()!.width + 1);
  await shot(phone, "phone-2-popup");
  await phone.goto(watchPath);
  expect(await fits()).toBe(true);
  await shot(phone, "phone-3-watch-locked");
  await phone.goto(bookPath);
  await pickSlot(phone, 0);
  expect(await fits()).toBe(true);
  await shot(phone, "phone-4-booking");
  await phone.goto(confirmedPath);
  expect(await fits()).toBe(true);
  await shot(phone, "phone-5-thank-you");
  expect(errors).toEqual([]);
});
