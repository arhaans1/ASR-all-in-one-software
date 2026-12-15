import { createHash, randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, tick, unique } from "./helpers";

// The live test of 15 Dec: a funnel's booking step built as a custom page (through the MCP connector), with a details
// form and the calendar's booking page in a frame. Saving the details used to send the visitor straight to the
// thank-you page before they'd picked a time (no appointment, no Schedule event). Now the form stays on the page, the
// visitor books in the frame, and only then goes to the thank-you page, with the Pixel's Schedule event and the
// Conversions API's sharing one event id.
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const PIXEL = "123456789012345";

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
  return async <T = Record<string, unknown>>(name: string, args: Record<string, unknown>): Promise<T> => {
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

/** Conversions API posts the mock received for the e2e dataset. */
async function capiPosts() {
  return (await sentTo("graph")).filter((r) => r.method === "POST" && r.path.endsWith(`/${PIXEL}/events`));
}

test("funnel booking step: saving the details keeps the visitor on the page; the thank-you page comes once they've booked, with one Schedule event", async ({ page, request, browser, baseURL }) => {
  const { subAccountId: sub } = await newWorkspace(page, "BookStep");
  const mcp = await connect(page, request);

  // Meta: the dataset with its Conversions API token, on the whole site (Schedule on booking is on by default).
  const dataset = await mcp<{ id: string }>("save_meta_dataset", { sub_account_id: sub, pixel_id: PIXEL, name: "Coach pixel", conversions_api_token: "e2e-capi-token-0123456789" });
  await mcp("set_tracking", { sub_account_id: sub, meta_dataset_id: dataset.id });

  const { calendarId } = await mcp<{ calendarId: string }>("create_calendar_quick", { sub_account_id: sub, name: "Strategy call", duration_minutes: 30 });
  const { id: funnelId } = await mcp<{ id: string }>("create_funnel_from_template", { sub_account_id: sub, type: "blank", name: "Fully booked" });

  // The booking step as the live funnel had it: the details form first; the calendar shows once they're saved.
  const booking = await mcp<{ id: string }>("create_website_page", {
    sub_account_id: sub,
    title: "Booking",
    slug: "booking",
    html: `<!doctype html><html><head><title>Book your call</title></head><body>
<h1>Book your free plan call</h1>
<form id="details" data-asr-form="auto" data-asr-form-name="Booking details">
  <input name="name" aria-label="Your name" required>
  <input name="email" type="email" aria-label="Your email" required>
  <input type="hidden" name="tier" data-asr-param="tier">
  <button type="submit">Save My Details</button>
  <div data-asr-success hidden>Your details are in. Pick a time in the calendar.</div>
</form>
<div id="cal" hidden><iframe title="Pick a time" src="${baseURL}/book/${calendarId}?embed=1" style="width:100%;min-height:900px;border:0"></iframe></div>
<script>document.addEventListener('asr:submitted',function(){document.getElementById('cal').hidden=false});</script>
</body></html>`,
  });
  const thanks = await mcp<{ id: string }>("create_website_page", {
    sub_account_id: sub,
    title: "Booking thank you",
    slug: "booking-thank-you",
    html: `<!doctype html><html><head><title>Confirmed</title></head><body><h1>Your free plan call is confirmed</h1></body></html>`,
  });
  await mcp("add_funnel_step", { sub_account_id: sub, funnel_id: funnelId, page_id: booking.id, name: "Booking", publish: true });
  await mcp("add_funnel_step", { sub_account_id: sub, funnel_id: funnelId, page_id: thanks.id, name: "Thank you", publish: true });
  await mcp("publish_funnel", { sub_account_id: sub, funnel_id: funnelId, allow_placeholders: true });

  // The funnel leaves the form on the page (its calendar takes people on), so it has no redirect of its own.
  const [form] = await db`select id, settings from forms where sub_account_id = ${sub} and name = 'Booking details'`;
  expect((form!.settings as { redirectUrl?: string | null }).redirectUrl ?? null).toBeNull();
  // As in the live funnel, someone points it at the thank-you page anyway: from this page it still stays.
  const thankYou = `${baseURL}/p/${sub}/booking-thank-you`;
  await page.goto(`/s/${sub}/forms/${form!.id}`);
  await page.getByLabel("Or send them to a page").fill(thankYou);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();

  // A visitor with the Meta Pixel (recorded here, in the page and in the frame).
  const visitor = await (await browser.newContext()).newPage();
  const pixel: { frame: string; args: unknown[] }[] = [];
  await visitor.exposeBinding("__pixel", ({ frame }, args: unknown[]) => void pixel.push({ frame: frame.url(), args }));
  await visitor.addInitScript(() => {
    const w = window as unknown as { fbq?: unknown; __pixel: (a: unknown[]) => void };
    const fbq = (...args: unknown[]) => w.__pixel(args);
    w.fbq = Object.assign(fbq, { loaded: true, version: "2.0", queue: [] as unknown[], push: fbq, callMethod: fbq });
  });
  await visitor.goto(`/p/${sub}/booking?tier=Starter`);
  await expect(visitor.locator('meta[name="asr-next-step"]')).toHaveAttribute("content", thankYou);
  const email = `${unique("asha")}@gmail.com`;
  await visitor.getByLabel("Your name").fill("Asha Iyer");
  await visitor.getByLabel("Your email").fill(email);
  await visitor.getByRole("button", { name: "Save My Details" }).click();

  // Their details are saved and they stay to pick a time: no thank-you page yet, and no appointment.
  await expect(visitor.getByText("Your details are in. Pick a time in the calendar.")).toBeVisible();
  const contact = await eventually(async () => (await db`select id, custom_fields from contacts where sub_account_id = ${sub} and email = ${email}`)[0], "the contact");
  await visitor.waitForTimeout(1500);
  expect(new URL(visitor.url()).pathname).toBe(`/p/${sub}/booking`);
  expect(await db`select id from appointments where contact_id = ${contact.id}`).toEqual([]);

  // They book in the frame.
  const frame = visitor.frameLocator('iframe[title="Pick a time"]');
  const times = frame.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ });
  for (let i = 0; i < 7 && !(await times.first().isVisible().catch(() => false)); i++) {
    const days = frame.getByRole("group", { name: "Days" }).getByRole("button");
    await expect(days.first()).toBeVisible();
    const pressed = await days.evaluateAll((els) => els.findIndex((e) => e.getAttribute("aria-pressed") === "true"));
    if (pressed + 1 < (await days.count())) await days.nth(pressed + 1).click();
    else await frame.getByRole("button", { name: "Next month" }).click();
  }
  await times.first().click();
  await frame.getByLabel("Your name").fill("Asha Iyer");
  await frame.getByLabel("Email").fill(email);
  await frame.getByRole("button", { name: "Confirm booking" }).click();

  // Only now: the thank-you page, with the booked time.
  await visitor.waitForURL(new RegExp(`/p/${sub}/booking-thank-you\\?.*asr_booked=\\d+-\\d+`));
  await expect(visitor.getByRole("heading", { name: "Your free plan call is confirmed" })).toBeVisible();
  const [appt] = await db`select id, status, tracking from appointments where calendar_id = ${calendarId} and contact_id = ${contact.id}`;
  expect(appt).toMatchObject({ status: "booked" });
  // The booking kept the page's visit (its address), not the frame's.
  // The page's own address (on the app's address the HTML page runs in its sandboxed /site frame), not the frame's.
  expect((appt!.tracking as { event_source_url?: string }).event_source_url).toMatch(new RegExp(`/(p|site)/${sub}/booking`));

  // One Pixel Schedule event, sent by the page around the frame, with the booking's event id.
  const schedule = pixel.filter((p) => p.args[0] === "track" && p.args[1] === "Schedule");
  expect(schedule).toHaveLength(1);
  expect(schedule[0]!.frame).toContain(`/p/${sub}/booking`);
  const eventId = (schedule[0]!.args[3] as { eventID: string }).eventID;
  expect(eventId).toBeTruthy();
  expect((appt!.tracking as { event_id?: string }).event_id).toBe(eventId);

  // The Conversions API sends the same event id, so Meta counts the booking once.
  const before = (await capiPosts()).length;
  const sent = await eventually(
    async () => {
      await tick();
      return (await capiPosts()).slice(before).map((r) => r.body as { data: { event_name: string; event_id: string }[] }).find((b) => b.data[0]!.event_name === "Schedule");
    },
    "the Schedule event",
    40_000,
  );
  expect(sent.data[0]!.event_id).toBe(eventId);
});
