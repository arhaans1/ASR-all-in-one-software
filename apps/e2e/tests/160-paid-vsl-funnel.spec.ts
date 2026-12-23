import { createHash, createHmac, randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { db, newWorkspace, pickSlot, unique } from "./helpers";

// A Paid VSL call booking funnel built and run only through the MCP connector (as Claude would), then used by a
// visitor: pop-up form → ₹149 Razorpay checkout (the mock) → the locked watch page (play/pause only, no seek bar or
// speed) → the "Book your call" button once enough has been watched (beats to /api/vsl/watch, capped on the server) →
// the booking page with the qualifying question. The MCP readers then show the lead, the payment and the progress.
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
// The e2e app's APP_ENCRYPTION_KEY (servers/env.ts): the watch token is signed with it.
const KEY = Buffer.alloc(32, 7).toString("base64");
const watchToken = (pageId: string, contactId: string) => {
  const key = createHmac("sha256", Buffer.from(KEY, "base64")).update("paid-vsl-watch").digest();
  return `${contactId}.${createHmac("sha256", key).update(`${pageId}:${contactId}`).digest("base64url").slice(0, 22)}`;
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

test("MCP: a Paid VSL call booking funnel built, published and run end to end", async ({ page, request, browser }) => {
  test.setTimeout(180_000);
  const { subAccountId: sub } = await newWorkspace(page, "Paidvsl");
  const mcp = await connect(page, request);

  expect(await mcp("connect_payment_gateway", { sub_account_id: sub, provider: "razorpay", key_id: "rzp_test_vsl123", key_secret: "e2e_test_secret", webhook_secret: "e2e_webhook_secret" })).toMatchObject({ connected: true });
  const calendar = await mcp<{ id: string }>("create_calendar", { sub_account_id: sub, name: "Strategy call" });

  // Create with typed settings, then change everything the funnel is made of.
  const name = unique("Clients VSL");
  const created = await mcp("create_paid_vsl_funnel", { sub_account_id: sub, name, price: "₹99", video_url: "https://cdn.e2e.test/vsl.mp4", book_after_minutes: 10, whatsapp_channel: "none" });
  const funnelId = created.id as string;
  expect(created).toMatchObject({ status: "draft", settings: { price: "₹99", bookAfterMinutes: 10, videoUrl: "https://cdn.e2e.test/vsl.mp4", whatsappChannel: "none" }, payment: { product: { amount: 99, status: "archived" }, razorpay: { connected: true, mode: "test" } } });
  expect((await mcp<any[]>("list_funnels", { sub_account_id: sub, type: "paid_vsl_call" })).map((f) => f.id)).toEqual([funnelId]);

  const updated = await mcp("update_paid_vsl_funnel", {
    sub_account_id: sub,
    funnel_id: funnelId,
    price: "₹149",
    book_after_minutes: 1,
    calendar_id: calendar.id,
    landing: { heading: "Get 10 clients a month", cta_label: "Watch for ₹149" },
    popup: { heading: "Watch the training", submit_label: "Continue to payment" },
    player: { heading: "Your training", locked_text: "Buy access to watch this video." },
    qualifying_questions: [{ id: "revenue", label: "Your monthly revenue?", kind: "text", required: true, options: [] }],
    stage_names: { watched: "Watched VSL" },
  });
  expect(updated.changed).toEqual(["settings", "landing", "popup", "form", "player", "questions", "stages"]);
  expect(updated.funnel).toMatchObject({ payment: { product: { amount: 149 } }, booking: { calendar: { id: calendar.id, questions: [{ id: "revenue" }] } }, watch: { player: { effectiveUnlockMinutes: 1 } } });
  expect(updated.funnel.pipeline.stages.map((s: { name: string }) => s.name)).toEqual(["Registered", "Paid", "Watched VSL", "Booked"]);
  const followup = await mcp("set_paid_vsl_followup", { sub_account_id: sub, funnel_id: funnelId, reminders: [{ after_minutes: 20, email_subject: "Your video is waiting", email_body: "Finish here: {{funnel.offer_link}}" }] });
  expect(followup.reminders).toEqual([{ afterMinutes: 20, emailSubject: "Your video is waiting", emailBody: "Finish here: {{funnel.offer_link}}", whatsappText: null }]);
  await expect(mcp("set_paid_vsl_followup", { sub_account_id: sub, funnel_id: funnelId, enabled: true })).rejects.toThrow("Publish the funnel first");

  const live = await mcp("publish_funnel", { sub_account_id: sub, funnel_id: funnelId, allow_placeholders: true });
  expect(live.status).toBe("published");
  const funnel = await mcp("get_paid_vsl_funnel", { sub_account_id: sub, funnel_id: funnelId });
  expect(funnel).toMatchObject({ status: "published", payment: { product: { status: "active" } }, followup: { status: "active" } });
  const landingUrl = new URL(funnel.landing.liveUrl).pathname;
  const watchUrl = new URL(funnel.watch.liveUrl).pathname;
  const watchPageId = funnel.watch.pageId as string;

  // Without access the watch page shows only the locked message.
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(watchUrl);
  await expect(stranger.getByText("Buy access to watch this video.")).toBeVisible();
  await expect(stranger.getByRole("button", { name: "Play" })).toHaveCount(0);
  await stranger.close();

  // The visitor: landing → pop-up → checkout → Razorpay (mock) → watch page.
  const visitor = await (await browser.newContext()).newPage();
  const errors: string[] = [];
  visitor.on("pageerror", (e) => errors.push(e.message));
  await visitor.route("https://cdn.e2e.test/**", (r) => r.fulfill({ status: 404, body: "" }));
  const email = `${unique("priya")}@gmail.com`;
  // From an ad: UTMs and Meta's click id, carried from the pop-up to the checkout (docs/PAYMENTS.md "From a form to the checkout").
  await visitor.goto(`${landingUrl}?utm_source=facebook&utm_campaign=launch&utm_content=vsl-ad&fbclid=E2EvslClick123`);
  await expect(visitor.getByRole("heading", { name: "Get 10 clients a month" })).toBeVisible();
  await visitor.getByRole("link", { name: "Watch for ₹149" }).or(visitor.getByRole("button", { name: "Watch for ₹149" })).first().click();
  const sheet = visitor.locator("[data-asr-popup-shell]");
  await expect(sheet.getByRole("heading", { name: "Watch the training" })).toBeVisible();
  await sheet.getByRole("textbox", { name: /^Name/ }).fill("Priya Nair");
  await sheet.getByRole("textbox", { name: /^WhatsApp number/ }).fill("98450 55555");
  await sheet.getByRole("textbox", { name: /^Email/ }).fill(email);
  await sheet.getByRole("checkbox").check();
  await sheet.getByRole("button", { name: "Continue to payment" }).click();
  await visitor.waitForURL(/\/pay\/[0-9a-f-]{36}\?.*asr_h=/, { timeout: 30_000 });
  await expect(visitor.getByText(/149/).first()).toBeVisible();
  // The hand-off filled in the buyer's details from the form.
  await expect(visitor.getByLabel("Your name")).toHaveValue("Priya Nair");
  await expect(visitor.getByLabel("Email")).toHaveValue(email);
  await expect(visitor.locator("#co-phone")).toHaveValue("+919845055555");
  await visitor.getByRole("button", { name: /pay/i }).first().click();
  await visitor.waitForURL(/localhost:4010\/rzp\//);
  // The pending order already belongs to the form's contact and keeps the funnel's tracking (for Meta's Purchase).
  const [lead] = await db<{ id: string }[]>`select id from contacts where sub_account_id = ${sub} and email = ${email}`;
  const [pending] = await db<{ contact_id: string | null; tracking: Record<string, string> }[]>`select contact_id, tracking from orders where sub_account_id = ${sub} and customer->>'email' = ${email}`;
  expect(pending!.contact_id).toBe(lead!.id);
  expect(pending!.tracking).toMatchObject({ utm_source: "facebook", utm_campaign: "launch", utm_content: "vsl-ad", fbclid: "E2EvslClick123", initial_referrer: "direct" });
  expect(pending!.tracking.fbc).toMatch(/^fb\.1\.\d+\.E2EvslClick123$/);
  expect(pending!.tracking.landing_page_url).toContain(landingUrl);
  // The form response: the landing page, never forms.js's internal parameters.
  const [submission] = await db<{ tracking: Record<string, string>; meta: Record<string, string> }[]>`select tracking, meta from form_submissions where contact_id = ${lead!.id}`;
  expect(submission!.tracking).toMatchObject({ utm_source: "facebook", fbclid: "E2EvslClick123", initial_referrer: "direct" });
  expect(submission!.tracking.event_source_url).toContain(landingUrl);
  expect(JSON.stringify(submission)).not.toMatch(/asr_trk|asr_style/);
  await expect(visitor.locator("[data-amount]")).toHaveText("INR 149.00");
  await visitor.getByRole("link", { name: "Pay now" }).click();
  await visitor.waitForURL((u) => u.pathname === watchUrl, { timeout: 30_000 });
  // After paying (docs/PAYMENTS.md "After paying: the next step"): the watch page took the one-time reference, kept a
  // signed watch pass (httpOnly cookie, this host and page) and cleaned the address. The buyer stays known (asr_c) and
  // the ad's campaign and Meta ids came along (docs/FUNNELS.md "Paid VSL call booking").
  const after = new URL(visitor.url());
  expect(after.searchParams.has("asr_ty")).toBe(false);
  expect(after.searchParams.has("v")).toBe(false);
  expect(after.searchParams.get("asr_c")).toMatch(/^[0-9a-z-]{36}\./);
  expect(after.searchParams.get("utm_source")).toBe("facebook");
  expect(after.searchParams.get("fbclid")).toBe("E2EvslClick123");
  expect(after.searchParams.get("asr_fbc")).toMatch(/^fb\.1\.\d+\.E2EvslClick123$/);
  const pass = (await visitor.context().cookies()).find((c) => c.name === "asr_vw");
  expect(pass).toMatchObject({ httpOnly: true, sameSite: "Lax", path: watchUrl });
  // A plain reload (no token in the address) still opens it, from the pass.
  await visitor.goto(watchUrl);
  await expect(visitor.getByRole("button", { name: "Play" })).toBeVisible();
  // Nobody else gets it: a cached copy is never shown, and the pass is only this browser's.
  const other = await (await browser.newContext()).newPage();
  await other.goto(watchUrl);
  await expect(other.getByText("Buy access to watch this video.")).toBeVisible();
  // A forged pass doesn't open it either.
  await other.context().addCookies([{ ...pass!, value: `${pass!.value.slice(0, -2)}xx` }]);
  await other.goto(watchUrl);
  await expect(other.getByText("Buy access to watch this video.")).toBeVisible();
  await other.close();

  // The locked player: our play/pause only, no browser controls, and the button isn't there yet.
  await expect(visitor.getByRole("heading", { name: "Your training" })).toBeVisible();
  await expect(visitor.getByRole("button", { name: "Play" })).toBeVisible();
  await expect(visitor.locator("video")).not.toHaveAttribute("controls", /.*/);
  await expect(visitor.locator("input[type=range]")).toHaveCount(0);
  await expect(visitor.getByText(/Keep watching: the button to book your call appears in 1:00/)).toBeVisible();
  await expect(visitor.getByRole("link", { name: "Book your call" })).toHaveCount(0);

  // The contact paid; beats count watched time, capped by the clock on the server.
  const [buyer] = await db<{ id: string; tags: string[] }[]>`select id, tags from contacts where sub_account_id = ${sub} and email = ${email}`;
  expect(buyer!.tags).toEqual(expect.arrayContaining(["fn-pvsl-registered"]));
  const [order] = await db<{ status: string; amount: number }[]>`select status, amount from orders where sub_account_id = ${sub} and contact_id = ${buyer!.id}`;
  expect(order).toEqual({ status: "paid", amount: 14900 });
  const token = watchToken(watchPageId, buyer!.id);
  const beat = (s: number) => request.post("/api/vsl/watch", { data: { page: watchPageId, t: token, s, p: s } });
  expect((await request.post("/api/vsl/watch", { data: { page: watchPageId, t: `${buyer!.id}.forged`, s: 30, p: 1 } })).status()).toBe(403);
  const first = await (await beat(600)).json();
  expect(first.watched).toBeLessThanOrEqual(36);
  expect(first.unlocked).toBe(false);

  // A part hidden until the video unlocks and the player's own button (docs/FUNNELS.md "Hide until the video unlocks",
  // "Your own Book button"), set through MCP. While it's locked the server sends none of it: not the part, not the
  // button's HTML, not the booking link.
  const bookingPath = new URL(funnel.booking.liveUrl).pathname;
  await mcp("insert_node", { sub_account_id: sub, page_id: watchPageId, element: "headline", props: { text: "Bonus: the offer stack" }, hide_until_video_unlocks: true });
  const ownButton = '<a href="{href}" target="_blank" class="mine">Grab my call slot</a><style>.mine{display:inline-block;padding:14px 28px;background:#111;color:#fff;border-radius:12px}</style>';
  const withButton = await mcp("update_paid_vsl_funnel", { sub_account_id: sub, funnel_id: funnelId, player: { unlock_button_html: ownButton } });
  expect(withButton.funnel.watch.player).toMatchObject({ unlockButtonHtml: ownButton, unlockButtonShown: "custom" });
  await mcp("publish_page", { sub_account_id: sub, page_id: watchPageId });
  const lockedHtml = await (await visitor.request.get(watchUrl)).text();
  expect(lockedHtml).toContain("Your training");
  for (const secret of ["Bonus: the offer stack", "Grab my call slot", "unlockButtonHtml", "{href}", bookingPath]) expect(lockedHtml, secret).not.toContain(secret);

  // The watch time is reached: the page (still locked when it loads) asks at once, the server unlocks it (the watched
  // tag, the deal's stage) and sends the hidden part and the button, drawn in place without a reload.
  await db`update vsl_watch_progress set watched_seconds = 60 where contact_id = ${buyer!.id}`;
  const loaded = await visitor.goto(watchUrl);
  expect(await loaded!.text()).not.toContain("Bonus: the offer stack");
  await expect(visitor.getByRole("heading", { name: "Bonus: the offer stack" })).toBeVisible();
  const own = visitor.getByRole("link", { name: "Grab my call slot" });
  await expect(own).toBeVisible();
  expect(await own.getAttribute("href")).toMatch(new RegExp(`${bookingPath}\\?asr_c=[0-9a-z-]{36}\\.`));
  await expect(own).not.toHaveAttribute("target", /.*/);
  await expect(visitor.getByRole("link", { name: "Book your call" })).toHaveCount(0);
  expect(await (await beat(0)).json()).toMatchObject({ unlocked: true, unlockSeconds: 60 });
  await expect.poll(async () => (await db<{ tags: string[] }[]>`select tags from contacts where id = ${buyer!.id}`)[0]!.tags).toEqual(expect.arrayContaining(["fn-pvsl-watched"]));
  // It fits a phone and a computer: nothing cut off, no sideways scrolling.
  for (const width of [390, 1280]) {
    await visitor.setViewportSize({ width, height: 844 });
    expect(await visitor.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const box = (await own.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.height).toBeGreaterThan(20);
  }
  await visitor.setViewportSize({ width: 1280, height: 720 });

  // Reloading (or the emailed link, another device) remembers it: the part and the button are there at once and lead to
  // the booking page.
  await visitor.goto(`${watchUrl}?v=${encodeURIComponent(token)}`);
  await expect(visitor.getByRole("heading", { name: "Bonus: the offer stack" })).toBeVisible();
  const book = visitor.getByRole("link", { name: "Grab my call slot" });
  await expect(book).toBeVisible();
  await book.click();
  // The booking page knows the buyer: their name and email are filled in from the contact link (asr_c), no PII in the address.
  await visitor.waitForURL(new RegExp(`${new URL(funnel.booking.liveUrl).pathname}\\?asr_c=`));
  expect(visitor.url()).not.toContain(encodeURIComponent(email));
  await pickSlot(visitor, 0);
  await expect(visitor.getByLabel("Your name")).toHaveValue("Priya Nair");
  await expect(visitor.getByLabel("Email")).toHaveValue(email);
  await visitor.getByLabel("Your name").fill("Priya Nair");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByLabel("Phone (WhatsApp)").fill("98450 55555");
  await visitor.getByLabel(/Your monthly revenue/).fill("₹3 lakh");
  await visitor.getByRole("button", { name: "Confirm booking" }).click();
  // Booked on the funnel's booking page: on to its next step, the confirmation page (docs/CALENDARS.md).
  // It carries the booked time, shown at the top with Add to calendar links.
  await visitor.waitForURL(/-confirmed\?asr_booked=\d+-\d+&asr_bkn=/);
  await expect(visitor.getByText("You're booked!")).toHaveCount(0);
  await expect(visitor.getByText("Your booking")).toBeVisible();
  await expect(visitor.getByRole("link", { name: "Add to Google Calendar" })).toBeVisible();
  expect(errors).toEqual([]);

  // On the client's own domain, with "Book your call" set to the booking page's full address there (as people paste it):
  // the button still carries the buyer's contact link, opens in the same tab (the page's session goes with them) and
  // the booking form knows them (docs/FUNNELS.md "Paid VSL call booking"). The browser sends x-forwarded-host, as the
  // platform does for a real domain.
  const domain = `${unique("lp").toLowerCase()}.e2e-coach.test`;
  await mcp("add_domain", { sub_account_id: sub, hostname: domain });
  await db`update domains set status = 'active' where hostname = ${domain}`;
  const bookingSlug = new URL(funnel.booking.liveUrl).pathname.split("/").pop()!;
  const watchSlug = watchUrl.split("/").pop()!;
  const fullBookLink = `https://${domain}/${bookingSlug}`;
  const watchPage = await mcp("get_page", { sub_account_id: sub, page_id: watchPageId });
  const player = (watchPage.content.sections as { id: string; type: string }[]).find((s) => s.type === "vsl_watch")!;
  await mcp("update_section", { sub_account_id: sub, page_id: watchPageId, section_id: player.id, section: { ...player, ctaHref: fullBookLink } });
  await mcp("publish_page", { sub_account_id: sub, page_id: watchPageId });
  const onDomain = await (await browser.newContext({ extraHTTPHeaders: { "x-forwarded-host": domain } })).newPage();
  await onDomain.route("https://cdn.e2e.test/**", (r) => r.fulfill({ status: 404, body: "" }));
  await onDomain.goto(`/${watchSlug}?v=${encodeURIComponent(token)}`);
  // The player's own button: {href} is the booking page on this domain, with the contact link, in this tab.
  await expect(onDomain.getByRole("heading", { name: "Bonus: the offer stack" })).toBeVisible();
  const bookHere = onDomain.getByRole("link", { name: "Grab my call slot" });
  await expect(bookHere).toBeVisible();
  expect(await bookHere.getAttribute("href")).toMatch(new RegExp(`^/${bookingSlug}\\?asr_c=[0-9a-z-]{36}\\.`));
  await expect(bookHere).not.toHaveAttribute("target", /.*/);
  const tabs = onDomain.context().pages().length;
  await bookHere.click();
  await onDomain.waitForURL(new RegExp(`/${bookingSlug}\\?asr_c=`));
  expect(onDomain.context().pages().length).toBe(tabs);
  await pickSlot(onDomain, 0);
  await expect(onDomain.getByLabel("Your name")).toHaveValue("Priya Nair");
  await expect(onDomain.getByLabel("Email")).toHaveValue(email);
  await expect(onDomain.getByLabel("Phone (WhatsApp)")).toHaveValue(/98450\s*55555/);
  await onDomain.close();

  // The MCP readers.
  const leads = await mcp("list_paid_vsl_leads", { sub_account_id: sub, funnel_id: funnelId });
  expect(leads.counts).toMatchObject({ booked: 1 });
  expect(leads.leads[0]).toMatchObject({ contactId: buyer!.id, stage: "booked", paid: { amount: 149 }, watch: { unlockedAt: expect.any(String) }, booked: { status: "booked" } });
  expect(await mcp("list_paid_vsl_payments", { sub_account_id: sub, funnel_id: funnelId })).toMatchObject({ paidCount: 1, totalPaid: 149, payments: [{ status: "paid", amount: 149, provider: "razorpay" }] });
  const progress = await mcp("get_vsl_watch_progress", { sub_account_id: sub, funnel_id: funnelId, contact_id: buyer!.id });
  expect(progress.watchers).toEqual([expect.objectContaining({ contactId: buyer!.id, unlocked: true })]);
  const [tagged] = await db<{ tags: string[] }[]>`select tags from contacts where id = ${buyer!.id}`;
  expect(tagged!.tags).toEqual(expect.arrayContaining(["fn-pvsl-watched"]));

  // A payment that fails or is cancelled (docs/PAYMENTS.md "When a payment fails"): the built-in page with "Try again"
  // (the checkout, filled in); then the product's own "payment failed" page, set through MCP.
  const productId = (await db<{ id: string }[]>`select id from products where sub_account_id = ${sub} and status = 'active' and amount = 14900`)[0]!.id;
  const quitter = await (await browser.newContext()).newPage();
  const quitterEmail = `${unique("ravi")}@gmail.com`;
  await quitter.goto(`/pay/${productId}`);
  await quitter.getByLabel("Your name").fill("Ravi Kumar");
  await quitter.getByLabel("Email").fill(quitterEmail);
  await quitter.locator("#co-phone").fill("98450 66666");
  await quitter.getByRole("button", { name: /pay/i }).first().click();
  await quitter.waitForURL(/localhost:4010\/rzp\//);
  await quitter.getByRole("link", { name: "Cancel payment" }).click();
  await quitter.waitForURL(/\/pay\/return/);
  await expect(quitter.getByRole("heading", { name: "Payment didn't go through" })).toBeVisible();
  // No form before this checkout (no signed hand-off): "Try again" opens it with what they typed in this tab, kept in the
  // browser only. The same address anywhere else opens empty: nothing about anyone is shown.
  await quitter.getByTestId("pay-retry").click();
  await quitter.waitForURL((u) => u.pathname === `/pay/${productId}` && !u.searchParams.has("asr_h"));
  await expect(quitter.getByLabel("Email")).toHaveValue(quitterEmail);
  const someoneElse = await (await browser.newContext()).newPage();
  await someoneElse.goto(quitter.url());
  await expect(someoneElse.getByLabel("Email")).toHaveValue("");
  await someoneElse.close();
  await quitter.getByLabel("Your name").fill("Ravi Kumar");
  await quitter.getByLabel("Email").fill(quitterEmail);
  await quitter.locator("#co-phone").fill("98450 66666");
  expect(await mcp("update_product", { sub_account_id: sub, product_id: productId, failed_url: "https://failed.e2e.test/payment-failed" })).toMatchObject({ failedUrl: "https://failed.e2e.test/payment-failed" });
  let failedAt: URL | null = null;
  // Cancel → /pay/return → the failed page are redirects, and Playwright only routes the first request of a redirect
  // chain, so follow them here and stand in for the other site.
  await quitter.route(/localhost:4010\/rzp\/[^/]+\/cancel/, async (r) => {
    const back = (await r.fetch({ maxRedirects: 0 })).headers()["location"]!;
    const res = await r.fetch({ url: back, maxRedirects: 0 });
    failedAt = new URL(res.headers()["location"] ?? back);
    return r.fulfill({ status: 200, contentType: "text/html", body: "<h1>Payment failed</h1>" });
  });
  await quitter.getByRole("button", { name: /pay/i }).first().click();
  await quitter.waitForURL(/localhost:4010\/rzp\//);
  await quitter.getByRole("link", { name: "Cancel payment" }).click();
  await expect.poll(() => failedAt?.pathname ?? "").toBe("/payment-failed");
  // Someone else's site: no contact link or campaign is added.
  expect(failedAt!.searchParams.has("asr_c")).toBe(false);
  await quitter.close();
  expect(await mcp("update_product", { sub_account_id: sub, product_id: productId, failed_url: null })).toMatchObject({ failedUrl: null });

  // Delete: refused while published; then with its parts. The order stays.
  await expect(mcp("delete_funnel", { sub_account_id: sub, funnel_id: funnelId, delete_parts: true })).rejects.toThrow("Unpublish the funnel first.");
  await mcp("publish_funnel", { sub_account_id: sub, funnel_id: funnelId, published: false });
  expect(await mcp("delete_funnel", { sub_account_id: sub, funnel_id: funnelId, delete_parts: true })).toMatchObject({ ok: true, deleted: { id: funnelId }, removed: { pages: 4, productArchived: true } });
  expect((await db`select id from orders where sub_account_id = ${sub} and contact_id = ${buyer!.id}`).length).toBe(1);
});
