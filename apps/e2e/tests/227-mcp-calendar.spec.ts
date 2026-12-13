import { createHash, randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { MOCK_URL } from "../servers/env";
import { db, eventually, newWorkspace, openBooking, sentTo, tick, unique } from "./helpers";

// Calendars through the MCP connector (signed in with OAuth, as Claude would be): get_free_slots offers what the
// booking page offers, book_appointment books like the page (Meet link, Google event, the manage link in the
// confirmation), cancelling removes the Google event, and delete_appointment removes it too.
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
type GEvent = { id: string; status: string; hangoutLink?: string };
const google = async () => (await (await fetch(`${MOCK_URL}/__mock/google`)).json()) as { events: GEvent[] };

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

/** "Connect Google Calendar" on My profile, with Google's consent screen stood in for (as in spec 81). */
async function connectGoogle(page: Page) {
  await page.goto("/account/calendar");
  const href = await page.getByRole("link", { name: "Connect Google Calendar" }).getAttribute("href");
  const res = await page.request.get(href!, { maxRedirects: 0 });
  const consent = new URL(res.headers().location!);
  const back = new URL(consent.searchParams.get("redirect_uri")!);
  back.searchParams.set("code", "e2e-google-code");
  back.searchParams.set("state", consent.searchParams.get("state")!);
  await page.goto(back.pathname + back.search);
  await page.waitForURL(/\/account\/calendar\?sync=connected/);
}

type Slots = { days: { date: string; slots: { startsAt: string; time: string }[] }[] };

test("MCP calendars: free slots match the booking page; MCP bookings get the Meet link, Google event and manage link; cancel and delete remove the event", async ({ page, request, browser }) => {
  const { subAccountId: sub } = await newWorkspace(page, "Mcpcal");
  await connectGoogle(page);
  const mcp = await connect(page, request);
  const cal = await mcp<{ id: string }>("create_calendar", { sub_account_id: sub, name: "Strategy call", duration_minutes: 30, timezone: "Asia/Kolkata", min_notice_minutes: 0 });
  await mcp("update_calendar", { sub_account_id: sub, calendar_id: cal.id, meeting_link: "google_meet", notifications: { email: true } });

  // The same times as the booking page's first day (a visitor in India).
  const free = await mcp<Slots>("get_free_slots", { sub_account_id: sub, calendar_id: cal.id, timezone: "Asia/Kolkata" });
  expect(free.days.length).toBeGreaterThan(1);
  const visitor = await (await browser.newContext({ timezoneId: "Asia/Kolkata" })).newPage();
  await openBooking(visitor, cal.id);
  const onPage = await visitor.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ }).allTextContents();
  const label = (iso: string) => visitor.evaluate((at) => new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit" }).format(new Date(at)), iso);
  expect(await Promise.all(free.days[0]!.slots.map((s) => label(s.startsAt)))).toEqual(onPage);

  // Book the second day's first time for someone: Meet link, Google event and manage link, as on the booking page.
  const day = free.days[1]!;
  const email = `${unique("neha")}@example.com`;
  const booked = await mcp<{ appointmentId: string; manageUrl: string; meetingUrl: string; calendar_sync: string }>("book_appointment", {
    sub_account_id: sub, calendar_id: cal.id, starts_at: day.slots[0]!.startsAt, name: "Neha Shah", email,
  });
  expect(booked.calendar_sync).toBe("created");
  expect(booked.meetingUrl).toMatch(/^https:\/\/meet\.google\.com\/[a-z0-9]{3}-[a-z0-9]{4}-[a-z0-9]{3}$/);
  expect(booked.manageUrl).toMatch(/\/book\/manage\/[^/]+$/);
  const [appt] = await db`select external_event_id, meeting_url, origin from appointments where id = ${booked.appointmentId}`;
  expect(appt).toMatchObject({ meeting_url: booked.meetingUrl });
  expect(appt!.origin).toBeTruthy();
  expect((await google()).events.find((e) => e.id === appt!.external_event_id)).toMatchObject({ status: "confirmed", hangoutLink: booked.meetingUrl });
  // The time is no longer free, and the person's link opens their booking.
  const after = await mcp<Slots>("get_free_slots", { sub_account_id: sub, calendar_id: cal.id, date: day.date, timezone: "Asia/Kolkata" });
  expect(after.days[0]!.slots.map((s) => s.startsAt)).not.toContain(day.slots[0]!.startsAt);
  await visitor.goto(new URL(booked.manageUrl).pathname);
  await expect(visitor.getByRole("button", { name: "Reschedule" })).toBeVisible();
  // The confirmation email carries the reschedule / cancel link and the Meet link.
  const sent = await eventually(async () => {
    await tick();
    return (await sentTo("ses")).find((r) => r.path === "/v2/email/outbound-emails" && JSON.stringify(r.body).includes(email));
  }, "the confirmation email");
  expect(JSON.stringify(sent.body)).toContain(new URL(booked.manageUrl).pathname);
  expect(JSON.stringify(sent.body)).toContain(booked.meetingUrl);

  // Cancelled through MCP: the Google event is removed.
  expect(await mcp("set_appointment_status", { sub_account_id: sub, appointment_id: booked.appointmentId, status: "cancelled", reason: "Client asked" })).toEqual({ ok: true, calendar_sync: "removed" });
  expect((await google()).events.find((e) => e.id === appt!.external_event_id)!.status).toBe("cancelled");

  // Deleted through MCP: the event goes, then the booking.
  const again = await mcp<{ appointmentId: string }>("book_appointment", { sub_account_id: sub, calendar_id: cal.id, starts_at: day.slots[1]!.startsAt, name: "Neha Shah", email });
  const [second] = await db`select external_event_id from appointments where id = ${again.appointmentId}`;
  expect(second!.external_event_id).toBeTruthy();
  expect(await mcp("delete_appointment", { sub_account_id: sub, appointment_id: again.appointmentId })).toEqual({ deleted: true, calendar_sync: "removed" });
  expect((await google()).events.find((e) => e.id === second!.external_event_id)!.status).toBe("cancelled");
  expect(await db`select id from appointments where id = ${again.appointmentId}`).toHaveLength(0);
  await expect(mcp("delete_appointment", { sub_account_id: sub, appointment_id: again.appointmentId })).rejects.toThrow(/No appointment with that id/);
});
