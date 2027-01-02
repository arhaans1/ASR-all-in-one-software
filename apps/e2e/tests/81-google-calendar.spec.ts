import { expect, test, type Page } from "@playwright/test";
import { GOOGLE_ACCOUNT, MOCK_URL } from "../servers/env";
import { db, newWorkspace, nextDay, openBooking, sentTo, tick, unique } from "./helpers";

type GEvent = { id: string; status: string; summary?: string; description?: string; start: { dateTime: string }; end: { dateTime: string }; hangoutLink?: string; attendees?: { email: string }[]; transparency?: string };
const google = async (body?: unknown) =>
  (await (await fetch(`${MOCK_URL}/__mock/google`, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {})).json()) as { events: GEvent[] };

/**
 * "Connect Google Calendar", with Google's consent screen stood in for: the app's link sends the person to Google
 * (checked here, without loading Google), and Google sends them back to the app's callback with a code once they
 * allow access, or an error when they don't.
 */
async function connectGoogle(page: Page, allow: boolean) {
  const href = await page.getByRole("link", { name: "Connect Google Calendar" }).getAttribute("href");
  const res = await page.request.get(href!, { maxRedirects: 0 });
  expect(res.status()).toBe(307);
  const consent = new URL(res.headers().location!);
  expect(consent.origin + consent.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(Object.fromEntries(consent.searchParams)).toMatchObject({ client_id: "e2e-google-client", response_type: "code", access_type: "offline", prompt: "consent" });
  expect(consent.searchParams.get("scope")).toContain("https://www.googleapis.com/auth/calendar.freebusy");
  const back = new URL(consent.searchParams.get("redirect_uri")!);
  back.searchParams.set(allow ? "code" : "error", allow ? "e2e-google-code" : "access_denied");
  back.searchParams.set("state", consent.searchParams.get("state")!);
  await page.goto(back.pathname + back.search);
}

const timeLabel = (page: Page, at: Date) => page.evaluate((iso) => new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit" }).format(new Date(iso)), at.toISOString());

test("Google Calendar: a host connects their own calendar; its busy times block slots, bookings get an event with a Meet link, moves in Google move the booking, cancelling removes the event", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "GCal");

  // My profile → Calendar: Google's consent screen sends them back; cancelling there is said plainly.
  await page.goto("/account/calendar");
  await connectGoogle(page, false);
  await expect(page.getByRole("status")).toHaveText("Connecting was cancelled.");
  await connectGoogle(page, true);
  await page.waitForURL(/\/account\/calendar\?sync=connected/);
  await expect(page.getByRole("status")).toContainText("Connected. Your busy times now block your booking slots");
  await expect(page.getByText(`Google Calendar: ${GOOGLE_ACCOUNT}`)).toBeVisible();
  const [conn] = await db`select provider, account_email, encrypted_refresh_token from user_calendar_connections where account_email = ${GOOGLE_ACCOUNT} order by created_at desc limit 1`;
  expect(conn).toMatchObject({ provider: "google" });
  expect(String(conn!.encrypted_refresh_token)).not.toContain("e2e-google-refresh"); // stored encrypted

  // A one-person calendar hosted by them, with a Google Meet link for every booking.
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Video consultation");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  // Its settings say who has connected and link to My profile → Calendar; there's no second place to connect.
  const sync = page.getByTestId("calendar-sync-card");
  await expect(sync.getByText("Google Calendar connected")).toBeVisible();
  await expect(sync.getByRole("link", { name: "Open My profile → Calendar" })).toHaveAttribute("href", "/account/calendar");
  await expect(page.locator("[data-connect]")).toHaveCount(0);
  await page.getByLabel("Video meeting").selectOption("google_meet");
  await expect(page.getByText("The link is made in the host's Google Calendar")).toBeVisible(); // the host has connected Google
  // The person who books is invited by default; the owner gets a copy of every booking.
  await expect(page.getByLabel("Send calendar invite to the person who booked")).toBeChecked();
  await page.getByLabel("Extra invitees").fill("not-an-email");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(`Extra invitees: "not-an-email" isn't an email address`)).toBeVisible();
  const boss = `${unique("boss")}@gmail.com`;
  await page.getByLabel("Extra invitees").fill(boss);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Calendar saved.")).toBeVisible();

  // A visitor books the first time on the second day offered (a whole working day, whenever the test runs): the
  // event goes into the host's Google Calendar with a Meet link.
  const visitor = await (await browser.newContext({ timezoneId: "Asia/Kolkata" })).newPage();
  const email = `${unique("kavya")}@gmail.com`;
  const secondDay = async () => {
    await openBooking(visitor, calendarId);
    await nextDay(visitor);
  };
  await secondDay();
  await visitor.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ }).first().click();
  await visitor.getByLabel("Your name").fill("Kavya Rao");
  await visitor.getByLabel("Email").fill(email);
  await visitor.getByLabel("Phone (WhatsApp)").fill("98450 33333");
  await visitor.getByRole("button", { name: "Confirm booking" }).click();
  await expect(visitor.getByText("You're booked!")).toBeVisible();
  const meet = visitor.getByRole("link", { name: "Join with Google Meet" });
  await expect(meet).toHaveAttribute("href", /^https:\/\/meet\.google\.com\/[a-z0-9]{3}-[a-z0-9]{4}-[a-z0-9]{3}$/);
  const manageHref = (await visitor.getByRole("link", { name: /Reschedule or cancel/ }).getAttribute("href"))!;

  const [appt] = await db`select a.id, a.starts_at, a.ends_at, a.external_event_id, a.meeting_url from appointments a join contacts c on c.id = a.contact_id where a.calendar_id = ${calendarId} and c.email = ${email}`;
  expect(appt!.external_event_id).toBeTruthy();
  const event = (await google()).events.find((e) => e.id === appt!.external_event_id)!;
  expect(event).toMatchObject({ status: "confirmed", summary: "Video consultation: Kavya Rao", hangoutLink: await meet.getAttribute("href") });
  expect(event.description).toContain(`Email: ${email}`);
  expect(new Date(event.start.dateTime).getTime()).toBe(+appt!.starts_at);
  expect(appt!.meeting_url).toBe(event.hangoutLink);
  const insert = (await sentTo("google")).find((r) => r.method === "POST" && r.path.startsWith("/calendar/v3/calendars/primary/events"));
  expect(insert!.path).toContain("conferenceDataVersion=1");
  // Google is asked to email the booker their invite; the owner's copy is a second event, marked free.
  expect(insert!.path).toContain("sendUpdates=all");
  expect(event.attendees).toMatchObject([{ email }]);
  const copyOf = async () => (await google()).events.find((e) => e.attendees?.some((a) => a.email === boss))!;
  expect(await copyOf()).toMatchObject({ status: "confirmed", transparency: "transparent", attendees: [{ email: boss }], start: event.start });

  // Busy in Google for the next hour after it: those times aren't offered; the one after is.
  const t0 = new Date(appt!.starts_at);
  const at = (min: number) => new Date(+t0 + min * 60_000);
  await google({ busy: [{ start: at(30).toISOString(), end: at(90).toISOString() }] });
  await secondDay();
  const slots = visitor.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ });
  const labels = await slots.allTextContents();
  for (const blocked of [0, 30, 60]) expect(labels).not.toContain(await timeLabel(visitor, at(blocked)));
  expect(labels[0]).toBe(await timeLabel(visitor, at(90)));

  // The host drags the event to two hours later in Google Calendar: the next check moves the booking.
  await google({ busy: [], move: { id: event.id, start: at(120).toISOString(), end: at(150).toISOString() } });
  await expect
    .poll(async () => {
      await tick();
      return +(await db`select starts_at from appointments where id = ${appt!.id}`)[0]!.starts_at;
    })
    .toBe(+at(120));

  // The visitor moves it from their link: the confirmation's Join button and add-to-calendar links keep the Meet link.
  const meetUrl = event.hangoutLink!;
  await visitor.goto(manageHref);
  await visitor.getByRole("button", { name: "Reschedule" }).click();
  await nextDay(visitor);
  await visitor.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ }).first().click();
  await visitor.getByRole("button", { name: "Move my booking here" }).click();
  await expect(visitor.getByText("Your booking has moved")).toBeVisible();
  const moved = visitor.getByRole("status");
  await expect(moved.getByRole("link", { name: "Join with Google Meet" })).toHaveAttribute("href", meetUrl);
  for (const name of ["Add to Google Calendar", "Add to Outlook"]) {
    const link = new URL((await moved.getByRole("link", { name }).getAttribute("href"))!);
    expect(link.searchParams.get("location")).toBe(meetUrl);
    expect(link.searchParams.get("details") ?? link.searchParams.get("body")).toContain(`Join: ${meetUrl}`);
  }
  // The invite and the owner's copy move too, and the guests are told.
  const [now] = await db`select starts_at from appointments where id = ${appt!.id}`;
  await expect.poll(async () => +new Date((await google()).events.find((e) => e.id === event.id)!.start.dateTime)).toBe(+now!.starts_at);
  await expect.poll(async () => +new Date((await copyOf()).start.dateTime)).toBe(+now!.starts_at);
  const ics = decodeURIComponent((await moved.getByRole("link", { name: "Download for Apple Calendar (.ics)" }).getAttribute("href"))!);
  expect(ics).toContain(`LOCATION:${meetUrl}`);
  expect(ics).toContain(`URL:${meetUrl}`);

  // Staff cancel it in the app, with a reason: the event is removed from Google Calendar.
  await page.goto(`/s/${subAccountId}/calendars?tab=list&q=Kavya`);
  await page.getByRole("row", { name: /Kavya Rao/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel appointment" }).click();
  await page.getByRole("dialog").getByLabel("Reason (optional)").fill("Host is unwell");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel appointment" }).click();
  await expect(page.getByText("Appointment updated.")).toBeVisible();
  expect((await db`select cancel_reason from appointments where id = ${appt!.id}`)[0]!.cancel_reason).toBe("Host is unwell");
  await expect.poll(async () => (await google()).events.find((e) => e.id === event.id)!.status).toBe("cancelled");
  await expect.poll(async () => (await copyOf()).status).toBe("cancelled");
  const changes = (await sentTo("google")).filter((r) => (r.method === "PATCH" || r.method === "DELETE") && r.path.includes(event.id));
  expect(changes.length).toBeGreaterThan(0);
  for (const r of changes) expect(r.path).toContain("sendUpdates=all");
  expect((await db`select external_event_id from appointments where id = ${appt!.id}`)[0]!.external_event_id).toBeNull();

  // Disconnect: the calendar no longer blocks slots or gets bookings.
  await page.goto("/account/calendar");
  await page.getByRole("button", { name: "Disconnect Google Calendar" }).click();
  await expect(page.getByText("Disconnected.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Connect Google Calendar" })).toBeVisible();
  expect((await db`select count(*)::int n from user_calendar_connections where account_email = ${GOOGLE_ACCOUNT} and user_id = (select owner_user_id from calendars where id = ${calendarId})`)[0]!.n).toBe(0);
});
