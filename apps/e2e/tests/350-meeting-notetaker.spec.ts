import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { CRON_SECRET, MEETING_BOT_SECRET, R2_APP_URL, R2_URL } from "../servers/env";
import { addToTeam, db, eventually, newWorkspace, signInAdded, unique } from "./helpers";

// The meeting notetaker (docs/NOTETAKER.md). The test is the bot: it calls /api/meeting-bot like services/meeting-bot does
// and puts a sound file in the stand-in R2; Groq is the mock. R2, the bot's secret and Groq's key are on the R2 app only,
// so the main app shows what a missing setup looks like. Screenshots go to test-results/meeting-notetaker/.
const SHOTS = join(process.cwd(), "test-results", "meeting-notetaker");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`) });
test.use({ viewport: { width: 1440, height: 900 } });
/** A recording's own line, which opens and closes it. */
const row = (card: Locator) => card.locator("[data-recording-toggle]");
const wide = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
// The bot's calls take whichever meeting is due: one test at a time.
test.describe.configure({ mode: "serial" });

type Job = { id: string; claim: string; url: string; botName: string };
const bot = (path: string, body: unknown, secret = MEETING_BOT_SECRET, app = R2_APP_URL) =>
  fetch(`${app}/api/meeting-bot/${path}`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify(body) });
const sync = async (free: number, active: { id: string; claim: string; state: string }[] = []) => {
  const res = await bot("sync", { worker: "e2e-bot", version: "1", capacity: 20, free, active });
  expect(res.status).toBe(200);
  return (await res.json()) as { jobs: Job[]; stop: string[] };
};
/** The bot takes this meeting (and any other due one, which it leaves alone). */
const take = (id: string) => eventually(async () => (await sync(20)).jobs.find((j) => j.id === id), "the bot to get the meeting");

/** Both switches on (docs/NOTETAKER.md "Who may use it"): new workspaces start without the notetaker. */
const turnOn = async (agencyId: string, ...accounts: string[]) => {
  await db`insert into meeting_agency_access (agency_id, enabled) values (${agencyId}, true) on conflict (agency_id) do update set enabled = true`;
  for (const id of accounts) await db`insert into meeting_account_access (sub_account_id, agency_id, enabled) values (${id}, ${agencyId}, true) on conflict (sub_account_id) do update set enabled = true`;
};

/** Two seconds of silence as a WAV: any sound will do, the player only has to load it. */
function silence() {
  const data = Buffer.alloc(16_000);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(8000, 24); h.writeUInt32LE(8000, 28); h.writeUInt16LE(1, 32); h.writeUInt16LE(8, 34); h.write("data", 36); h.writeUInt32LE(data.length, 40);
  data.fill(128);
  return Buffer.concat([h, data]);
}
async function handIn(job: Job) {
  const held = { id: job.id, claim: job.claim, mime: "audio/webm" };
  const to = (await (await bot("upload", held)).json()) as { url: string; headers: Record<string, string> };
  expect(to.url.startsWith(`${R2_URL}/asr-private/`)).toBe(true);
  expect((await fetch(to.url, { method: "PUT", headers: to.headers, body: silence() })).status).toBe(200);
  const done = await bot("finish", { ...held, durationMs: 15_000, startedAt: new Date().toISOString(), participants: ["Asha Rao", "Ravi Menon"], turns: [{ s: 0, e: 4, n: "Asha Rao" }, { s: 5, e: 9, n: "Ravi Menon" }, { s: 10, e: 14, n: "Asha Rao" }] });
  expect(done.status).toBe(200);
}

test("a booking on an auto-record calendar is recorded, transcribed and shown on its contact", async ({ page }) => {
  test.setTimeout(180_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Notes");
  await turnOn(agencyId, subAccountId);
  const [contact] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, last_name) values (${agencyId}, ${subAccountId}, 'Ravi', 'Menon') returning id`;
  const [cal] = await db<{ id: string }[]>`insert into calendars (agency_id, sub_account_id, name, meeting_link) values (${agencyId}, ${subAccountId}, 'CAM Call Calendar', 'google_meet') returning id`;
  const starts = new Date(Date.now() + 3600_000);
  const [appt] = await db<{ id: string }[]>`insert into appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, meeting_url)
    values (${agencyId}, ${subAccountId}, ${cal!.id}, ${contact!.id}, ${starts}, ${new Date(starts.getTime() + 1800_000)}, 'https://meet.google.com/abc-defg-hij') returning id`;

  // The toggle: bookings already made are taken along.
  await page.goto(`${R2_APP_URL}/s/${subAccountId}/calendars/${cal!.id}`);
  await page.getByRole("switch", { name: "Auto-record meetings" }).check();
  await page.getByRole("button", { name: "Save changes" }).first().click();
  const rec = await eventually(async () => (await db<{ id: string; starts_at: Date }[]>`select id, starts_at from meeting_recordings where appointment_id = ${appt!.id} and status = 'scheduled'`)[0], "the recording to be scheduled");
  expect(rec.starts_at.getTime()).toBe(starts.getTime());
  await page.reload();
  await expect(page.getByRole("switch", { name: "Auto-record meetings" })).toBeChecked();

  // It moves with the booking; brought forward, it's due.
  await db`update appointments set starts_at = now(), ends_at = now() + interval '30 minutes' where id = ${appt!.id}`;
  await page.goto(`${R2_APP_URL}/s/${subAccountId}/contacts/${contact!.id}`);
  await page.getByRole("button", { name: "Call Recordings" }).click();
  const panel = page.locator("[data-meetings-panel]");
  await expect(panel.locator("[data-meeting]")).toHaveAttribute("data-status", "scheduled");

  // The bot's side: nothing without the secret, then joining, recording and handing in.
  expect((await bot("sync", {}, "wrong")).status).toBe(401);
  expect((await bot("sync", {})).status).toBe(400);
  const job = await take(rec.id);
  expect(job).toMatchObject({ url: "https://meet.google.com/abc-defg-hij", botName: expect.stringMatching(/Notetaker$/) });
  await sync(0, [{ id: job.id, claim: job.claim, state: "recording" }]);
  await page.reload();
  await expect(panel.getByText("Recording", { exact: true })).toBeVisible();
  await shot(page, "contact-recording");
  expect((await bot("upload", { id: job.id, claim: randomUUID(), mime: "audio/webm" })).status).toBe(409);
  await handIn(job);

  // The panel looks again by itself while something is moving.
  const card = panel.locator("[data-meeting]");
  await expect(card).toHaveAttribute("data-summary", "ready", { timeout: 40_000 });
  // Closed: a line with its title, date, length and status, and nothing else of it.
  await expect(row(card)).toHaveAttribute("aria-expanded", "false");
  await expect(row(card)).toContainText(/\d{4}.*0:15.*Ready/);
  await expect(card.locator("audio")).toHaveCount(0);
  await expect(card.getByText("Asha Rao")).toHaveCount(0);
  await shot(page, "contact-closed");
  // Opened with the keyboard, closed with a press on its line; what was typed inside stays.
  await row(card).focus();
  await page.keyboard.press("Enter");
  await expect(row(card)).toHaveAttribute("aria-expanded", "true");
  await expect(card.locator("audio")).toBeVisible();
  await expect(card.locator("[data-meeting-people]")).toHaveText("Participants: Asha Rao, Ravi Menon");
  const notes = card.locator("[data-meeting-notes]");
  await expect(notes.getByText("which brought forty leads")).toBeVisible();
  await expect(notes.getByText("Send the new creatives by Friday · Asha Rao")).toBeVisible();
  await expect(notes.getByText("Double the ad budget", { exact: true })).toBeVisible();
  const lines = notes.locator("[data-meeting-transcript] li");
  await expect(lines).toHaveCount(3);
  await expect(lines.nth(1)).toContainText("Ravi Menon");
  await shot(page, "contact-ready");
  await notes.getByLabel("Find in this transcript").fill("budget");
  await expect(lines).toHaveCount(1);
  await row(card).click();
  await expect(row(card)).toHaveAttribute("aria-expanded", "false");
  await expect(notes).toBeHidden();
  await expect(card.locator("audio")).toBeHidden();
  await page.keyboard.press("Space");
  await expect(notes.getByLabel("Find in this transcript")).toHaveValue("budget");
  await expect(lines).toHaveCount(1);

  // The sound comes from the private bucket through a signed link, for people who can open the contact only.
  const audio = `${R2_APP_URL}/api/meetings/${rec.id}/audio`;
  const res = await page.request.get(audio, { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  expect(res.headers().location).toContain(`${R2_URL}/asr-private/${subAccountId}/meetings/${rec.id}/`);
  expect((await fetch(res.headers().location!)).status).toBe(200);
  expect([302, 307, 401]).toContain((await fetch(audio, { redirect: "manual" })).status);

  // On a phone it's a tab of its own.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${R2_APP_URL}/s/${subAccountId}/contacts/${contact!.id}?tab=recordings`);
  await expect(card).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(row(card)).toHaveAttribute("aria-expanded", "false");
  await shot(page, "contact-phone");
  await row(card).click();
  await expect(notes.getByText("which brought forty leads")).toBeVisible();
  expect(await wide(page)).toBe(true);
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(page, "contact-phone-dark");
  await page.emulateMedia({ colorScheme: "light" });

  // A booking that's canceled takes its recording along.
  const [later] = await db<{ id: string }[]>`insert into appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, meeting_url)
    values (${agencyId}, ${subAccountId}, ${cal!.id}, ${contact!.id}, now() + interval '2 days', now() + interval '49 hours', 'https://meet.google.com/abc-defg-hij') returning id`;
  await db`update appointments set status = 'cancelled' where id = ${later!.id}`;
  expect((await db`select status, cancel_reason from meeting_recordings where appointment_id = ${later!.id}`)[0]).toMatchObject({ status: "canceled", cancel_reason: "appointment" });
});

test("Client Hub → Meetings: a pasted link, client and internal, stop and delete; the client can't see them", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "HubNotes");
  await turnOn(agencyId, subAccountId);
  await page.goto(`${R2_APP_URL}/agency/${agencyId}/chat?c=${subAccountId}`);
  await page.getByRole("navigation", { name: "Client" }).getByRole("link", { name: "Meetings" }).click();
  const panel = page.locator("[data-meetings-panel]");
  await expect(panel.getByText("No recorded meetings yet")).toBeVisible();

  const record = async (url: string, title: string, type?: string) => {
    await panel.getByRole("button", { name: "Record a meeting" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Google Meet link").fill(url);
    await dialog.getByLabel("Title").fill(title);
    if (type) await dialog.getByLabel("Type").selectOption({ label: type });
    await dialog.getByRole("button", { name: "Send the notetaker" }).click();
    return dialog;
  };
  const dialog = await record("https://zoom.us/j/123", "Not Meet");
  await expect(dialog.getByRole("alert")).toContainText("Google Meet link");
  await shot(page, "record-dialog");
  await dialog.getByLabel("Google Meet link").fill("meet.google.com/kkk-llll-mmm?authuser=1");
  await dialog.getByLabel("Title").fill("Launch review");
  await dialog.getByRole("button", { name: "Send the notetaker" }).click();
  await expect(dialog).toBeHidden();
  const card = (title: string) => panel.locator("[data-meeting]").filter({ hasText: title });
  await expect(card("Launch review")).toHaveCount(1);
  const id = (await card("Launch review").getAttribute("data-meeting"))!;
  await handIn(await take(id));
  await expect(card("Launch review")).toHaveAttribute("data-summary", "ready", { timeout: 40_000 });
  await row(card("Launch review")).click();
  await expect(card("Launch review").getByText("Double the ad budget", { exact: true })).toBeVisible();
  await shot(page, "hub-meetings");

  // One Google kept it out of: why, with what the page said and a picture of it.
  await record("https://meet.google.com/ggg-hhhh-iii", "Blocked call");
  await expect(card("Blocked call")).toHaveCount(1);
  const blocked = await take((await card("Blocked call").getAttribute("data-meeting"))!);
  const shotOf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(300, 1)]).toString("base64");
  expect(await (await bot("failed", { id: blocked.id, claim: blocked.claim, error: "google_blocked", retry: false, detail: "Joined as a guest\nYou can't join this video call", shot: shotOf })).json()).toEqual({ status: "failed" });
  await page.reload();
  // Closed, it says that it failed; opened, why. Another one stays as it was.
  await expect(row(card("Blocked call"))).toContainText("Not recorded");
  await expect(card("Blocked call").getByText(/^Google blocked the notetaker/)).toHaveCount(0);
  await row(card("Launch review")).click();
  await row(card("Blocked call")).click();
  await expect(card("Blocked call").getByText(/^Google blocked the notetaker/)).toBeVisible();
  await expect(card("Launch review").getByText("Double the ad budget", { exact: true })).toBeVisible();
  await card("Blocked call").getByText("What the notetaker saw").click();
  await expect(card("Blocked call").getByText("You can't join this video call")).toBeVisible();
  await shot(page, "hub-blocked");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await card("Blocked call").scrollIntoViewIfNeeded();
  await shot(page, "hub-phone-dark");
  expect(await wide(page)).toBe(true);
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1440, height: 900 });
  const seen = await page.request.get(`${R2_APP_URL}/api/meetings/${blocked.id}/join-shot`, { maxRedirects: 0 });
  expect(seen.headers().location).toContain(`${R2_URL}/asr-private/${subAccountId}/meetings/${blocked.id}/join.jpg`);
  expect((await fetch(seen.headers().location!)).headers.get("content-type")).toBe("image/jpeg");

  // An internal one, stopped by the team while it's being recorded.
  await record("https://meet.google.com/nnn-oooo-ppp", "Ops sync", "Internal meeting");
  await expect(card("Ops sync")).toHaveCount(1);
  const job = await take((await card("Ops sync").getAttribute("data-meeting"))!);
  await sync(0, [{ id: job.id, claim: job.claim, state: "recording" }]);
  await page.reload();
  await row(card("Ops sync")).click();
  await expect(card("Ops sync").getByText("The notetaker is in the meeting.", { exact: false })).toBeVisible();
  await card("Ops sync").getByRole("button", { name: "Stop recording" }).click();
  await expect(card("Ops sync").getByText("Stopping", { exact: true })).toBeVisible();
  expect((await sync(0, [{ id: job.id, claim: job.claim, state: "recording" }])).stop).toEqual([job.id]);
  expect(await (await bot("failed", { id: job.id, claim: job.claim, error: "nobody_joined", retry: false })).json()).toEqual({ status: "canceled" });
  await panel.getByLabel("Type of meeting").selectOption("internal");
  await expect(card("Launch review")).toHaveCount(0);
  await expect(card("Ops sync").getByText("Canceled", { exact: true })).toBeVisible();
  await panel.getByLabel("Type of meeting").selectOption("");
  await panel.getByLabel("Search meetings").fill("ad budget");
  await expect(card("Ops sync")).toHaveCount(0);
  await expect(card("Launch review")).toHaveCount(1);
  await panel.getByLabel("Search meetings").fill("");
  // The menu is its own button: using it opens nothing, and it asks before it deletes.
  await card("Ops sync").getByRole("button", { name: "More for Ops sync" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(row(card("Ops sync"))).toHaveAttribute("aria-expanded", "false");
  await card("Ops sync").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(card("Ops sync")).toHaveCount(0);

  // The client's own people get neither the sound nor the row.
  const email = `${unique("mina")}@e2e.test`;
  await addToTeam(page, subAccountId, email, { name: "Mina Client" });
  const theirs = await (await browser.newContext()).newPage();
  await signInAdded(theirs, "Mina Client", email);
  expect((await theirs.request.get(`${R2_APP_URL}/api/meetings/${id}/audio`, { maxRedirects: 0 })).status()).toBe(404);
});

test("without its settings the app says so, takes meetings anyway and nothing breaks", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "NoNotes");
  await turnOn(agencyId, subAccountId);
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}&tab=meetings`);
  const panel = page.locator("[data-meetings-panel]");
  await expect(panel.getByText("The notetaker isn't set up yet")).toBeVisible();
  await shot(page, "hub-not-set-up");
  await panel.getByRole("button", { name: "Record a meeting" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Google Meet link").fill("https://meet.google.com/qqq-rrrr-sss");
  await dialog.getByLabel("When").selectOption("later");
  await dialog.getByRole("button", { name: "Schedule" }).click();
  await expect(panel.locator("[data-meeting]")).toHaveAttribute("data-status", "scheduled");
  await row(panel.locator("[data-meeting]")).click();
  await panel.getByRole("button", { name: "Don't record" }).click();
  await expect(panel.locator("[data-meeting]")).toHaveAttribute("data-status", "canceled");

  const base = new URL(page.url()).origin;
  expect((await bot("sync", {}, MEETING_BOT_SECRET, base)).status).toBe(503);
  const run = (secret: string) => fetch(`${base}/api/meetings/run`, { method: "POST", headers: { authorization: `Bearer ${secret}` } });
  expect((await run("wrong")).status).toBe(401);
  const ok = await run(CRON_SECRET);
  expect([ok.status, Object.keys((await ok.json()) as object).sort()]).toEqual([200, ["failed", "summarized", "transcribed"]]);
});

test("off until the super admin turns the agency on and the agency the account; Client Hub meetings are recorded by themselves", async ({ page }) => {
  test.setTimeout(180_000);
  const { agencyId, subAccountId, email } = await newWorkspace(page, "Switches");
  const [cal] = await db<{ id: string }[]>`insert into calendars (agency_id, sub_account_id, name, meeting_link, auto_record_meetings) values (${agencyId}, ${subAccountId}, 'Calls', 'google_meet', true) returning id`;
  const own = randomUUID();
  await db`insert into sub_accounts (id, agency_id, name, kind) values (${own}, ${agencyId}, 'Our workspace', 'internal')`;
  const settings = `${R2_APP_URL}/agency/${agencyId}/settings`;
  const hub = `${R2_APP_URL}/agency/${agencyId}/chat?c=${subAccountId}`;
  const panel = page.locator("[data-meetings-panel]");

  // A new agency: nothing to press anywhere.
  await page.goto(`${hub}&tab=meetings`);
  await expect(panel.locator('[data-notetaker-setup="off"]')).toContainText("off for this account");
  await expect(panel.getByRole("button", { name: "Record a meeting" })).toHaveCount(0);
  await page.goto(`${R2_APP_URL}/s/${subAccountId}/calendars/${cal!.id}`);
  await expect(page.getByRole("switch", { name: "Auto-record meetings" })).toBeDisabled();
  await page.goto(settings);
  const card = page.locator("#notetaker");
  await expect(card.locator('[data-notetaker-agency="off"]')).toBeVisible();
  await expect(card.getByRole("switch").first()).toBeDisabled();

  // The super admin's switch.
  const [me] = await db<{ id: string }[]>`select id from profiles where lower(email) = ${email.toLowerCase()}`;
  const admin = `${R2_APP_URL}/admin?q=${encodeURIComponent((await db<{ slug: string }[]>`select slug from agencies where id = ${agencyId}`)[0]!.slug)}`;
  await db`insert into platform_admins (user_id, role) values (${me!.id}, 'admin')`;
  await page.goto(admin);
  await page.getByRole("button", { name: /^Turn the notetaker on for/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByRole("button", { name: /^Turn the notetaker off for/ })).toBeVisible();
  await shot(page, "admin-switch");
  await db`delete from platform_admins where user_id = ${me!.id}`;

  // The agency's own, for its workspace only: the client's page stays without Record a meeting.
  await page.goto(settings);
  await expect(card.getByRole("switch", { name: "Notetaker for Our workspace" })).not.toBeChecked();
  await card.getByRole("switch", { name: "Notetaker for Our workspace" }).check();
  await card.getByRole("button", { name: "Save" }).click();
  await eventually(async () => (await db`select 1 from meeting_account_access where sub_account_id = ${own} and enabled`)[0], "the account's switch to be saved");
  await card.scrollIntoViewIfNeeded();
  await shot(page, "agency-switches");

  // Scheduled with the client from the chat: the box is ticked by itself, and the recording follows once the link is there.
  await addToTeam(page, subAccountId, `${unique("tara")}@e2e.test`, { name: "Tara Client" });
  await page.goto(hub);
  await page.getByRole("button", { name: "Schedule Meeting" }).click();
  const form = page.getByTestId("comm-meeting-form");
  await expect(form.getByLabel("Record with the notetaker")).toBeChecked();
  await form.getByLabel("Meeting title").fill("Monthly review");
  await shot(page, "schedule-dialog");
  await form.getByRole("button", { name: /Send Invites/ }).click();
  await expect(form).toBeHidden();
  const [meeting] = await db<{ id: string; notetaker: boolean }[]>`select id, notetaker from comm_meetings where sub_account_id = ${subAccountId}`;
  expect(meeting!.notetaker).toBe(true);
  await eventually(async () => (await db`select 1 from comm_meetings where id = ${meeting!.id} and invite_status <> 'pending'`)[0], "the invites to settle");
  await db`update comm_meetings set meet_url = 'https://meet.google.com/ttt-uuuu-vvv' where id = ${meeting!.id}`;
  await page.goto(`${hub}&tab=meetings`);
  await expect(panel.locator("[data-meeting]").filter({ hasText: "Monthly review" })).toHaveAttribute("data-status", "scheduled");
  await expect(panel.getByRole("button", { name: "Record a meeting" })).toHaveCount(0);
  await expect(panel.locator('[data-notetaker-setup="off"]')).toContainText("still recorded");
  await shot(page, "hub-client-off");
});
