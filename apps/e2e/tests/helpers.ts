import { expect, type Browser, type Locator, type Page } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import postgres from "postgres";
import { APP_URL, AUTH_URL, CRON_SECRET, e2eDatabaseUrl, MOCK_URL } from "../servers/env";

/** Superuser access to the test database, for checking what the app stored (never for arranging app state). */
export const db = postgres(e2eDatabaseUrl(), { max: 2, onnotice: () => {} });

export const unique = (prefix: string) => `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

/** A new Indian mobile number (E.164) each call: signups and invitations need one, and no two people share it. */
export const uniquePhone = () => `+919${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`;

/** Signs up through the login page (the fake Supabase Auth returns a session straight away). */
export async function signUp(page: Page, name: string, email: string, password = "e2e-password-1") {
  await createLogin(page, name, email, password);
  await expect(page.getByRole("heading", { name: /Welcome/ })).toBeVisible();
}

/** The same form without waiting for the welcome page: someone with an open invitation goes straight to that account. */
export async function createLogin(page: Page, name: string, email: string, password = "e2e-password-1") {
  await page.goto("/login?mode=signup");
  await page.getByLabel("Your name").fill(name);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Phone number").fill(uniquePhone());
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
}

/** Creates an agency from the home page; returns its id. */
export async function createAgency(page: Page, name: string) {
  await page.getByLabel("Agency name").fill(name);
  await page.getByRole("button", { name: "Create agency" }).click();
  await page.waitForURL(/\/agency\/[0-9a-f-]{36}/);
  return /\/agency\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

/** Creates a client account from the agency page; returns its id. */
export async function createClientAccount(page: Page, agencyId: string, name: string) {
  await page.goto(`/agency/${agencyId}`);
  await page.getByRole("button", { name: "New client account" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Business name").fill(name);
  await dialog.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/s\/[0-9a-f-]{36}/);
  return /\/s\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

/** A new person with an agency and one client account, ready to use. */
export async function newWorkspace(page: Page, label: string) {
  const email = `${unique(label)}@e2e.test`;
  await signUp(page, `${label} Owner`, email);
  const agencyId = await createAgency(page, `${label} Agency ${email.slice(label.length + 1, label.length + 7)}`);
  const subAccountId = await createClientAccount(page, agencyId, `${label} Clinic`);
  return { email, agencyId, subAccountId };
}

/** Runs every background job once, whatever the minute (pg_cron's own tick runs some only every 5 or 15 minutes). */
export async function tick() {
  const res = await fetch(`${APP_URL}/api/jobs/tick?all=1`, { method: "POST", headers: { authorization: `Bearer ${CRON_SECRET}` } });
  expect(res.status, await res.clone().text()).toBeLessThan(300);
  return res.json().catch(() => null);
}

/** What the app sent to a mocked outside service. */
export async function sentTo(service: "ses" | "razorpay" | "stripe" | "resend" | "graph" | "google" | "cashfree" | "instamojo" | "payu" | "paypal" | "fcm" | "openai" | "anthropic" | "xai" | "hooks" | "neverbounce" | "twilio" | "wa-worker") {
  const res = await fetch(`${MOCK_URL}/__mock/requests?service=${service}`);
  return (await res.json()) as { method: string; path: string; body: Record<string, unknown>; at: number; urgency?: string; bytes?: string; headers?: Record<string, string>; raw?: string }[];
}

/** An email sent through SES as text to search: one with files goes out as a whole MIME message, in base64. */
export function mailText(mail: { body: Record<string, unknown> }) {
  const raw = (mail.body as { Content?: { Raw?: { Data?: string } } }).Content?.Raw?.Data;
  if (!raw) return JSON.stringify(mail.body);
  const mime = Buffer.from(raw, "base64").toString("utf8");
  // Its parts are base64 too.
  const parts = [...mime.matchAll(/Content-Transfer-Encoding: base64\r?\n(?:[^\r\n]+\r?\n)*\r?\n([A-Za-z0-9+/=\r\n]+)/gi)].map((m) => Buffer.from(m[1]!, "base64").toString("utf8"));
  return [JSON.stringify(mail.body.Destination ?? null), mime, ...parts].join("\n");
}

export async function mock<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${MOCK_URL}${path}`, body === undefined ? undefined : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return (await res.json()) as T;
}

/** Polls until `fn` returns something truthy (for work the app finishes after the response). */
/**
 * page.goto that survives being cut short (net::ERR_ABORTED) by a navigation the previous page started on its own,
 * e.g. a client-side redirect or refresh still running after an action: waits for that to settle, then goes again.
 */
export async function gotoSettled(page: Page, url: string, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      return await page.goto(url);
    } catch (e) {
      if (i >= tries || !String(e).includes("ERR_ABORTED")) throw e;
      await page.waitForLoadState("load").catch(() => {});
    }
  }
}

export async function eventually<T>(fn: () => Promise<T | null | undefined | false>, what: string, timeoutMs = 20_000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

/**
 * Opens a booking page once it has hydrated. The server renders times in the calendar's zone and the browser then
 * switches them to the visitor's own, so a slot label read (or clicked) before that can name a different time.
 */
export async function openBooking(page: Page, calendarId: string) {
  await page.goto(`/book/${calendarId}`);
  const tz = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  // The widget's time zone button shows the browser's zone once it has taken over ("Kolkata (Asia)").
  await expect(page.getByRole("button", { name: `Time zone: ${zoneLabel(tz)}. Change` })).toBeVisible();
}

/** "Asia/Kolkata" → "Kolkata (Asia)", as the booking widget's time zone picker names it. */
export function zoneLabel(tz: string) {
  const parts = tz.split("/");
  const city = (parts.at(-1) ?? tz).replace(/_/g, " ");
  return parts.length > 1 ? `${city} (${parts.slice(0, -1).join(" / ").replace(/_/g, " ")})` : city;
}

/**
 * Clicks the n-th time (from 0) on the booking widget's first day that has that many. Late in the day (with the
 * default 2-hour notice) today may have only one or two times left, so later days are tried in turn.
 */
export async function pickSlot(page: Page, n: number) {
  const slots = page.getByRole("button", { name: /^\d{1,2}:\d{2} [ap]m$/ });
  await expect(slots.first()).toBeVisible();
  while ((await slots.count()) <= n) await nextDay(page);
  const label = (await slots.nth(n).textContent())!.trim();
  await slots.nth(n).click();
  return label;
}

/**
 * The booking widget's month calendar: picks the open day after the one picked now, going to the next month when this
 * month has no later open day. Returns the day's name ("Fri, 12 Dec").
 */
export async function nextDay(page: Page) {
  const days = page.getByRole("group", { name: "Days" }).getByRole("button");
  await expect(days.first()).toBeVisible();
  const labels = await days.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
  const pressed = await days.evaluateAll((els) => els.findIndex((e) => e.getAttribute("aria-pressed") === "true"));
  if (pressed + 1 < labels.length) {
    await days.nth(pressed + 1).click();
    await expect(days.nth(pressed + 1)).toHaveAttribute("aria-pressed", "true");
    return labels[pressed + 1]!;
  }
  await page.getByRole("button", { name: "Next month" }).click();
  await expect(days.first()).toHaveAttribute("aria-pressed", "true");
  return (await days.first().getAttribute("aria-label"))!;
}

/** Closes the portal's level-up / badge celebration whenever it covers what a test clicks (a first post earns intro_post). */
const celebrationPages = new WeakSet<Page>();
export async function closeCelebrations(page: Page) {
  if (celebrationPages.has(page)) return;
  celebrationPages.add(page);
  const dialog = page.locator("[data-celebration]");
  await page.addLocatorHandler(dialog, async () => {
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  });
}

/** The student asks for a sign-in link on the portal and opens it from the (mock) email. */
export async function studentSignIn(page: Page, subAccountId: string, email: string) {
  await closeCelebrations(page);
  await page.goto(`/learn/${subAccountId}`);
  const before = (await sentTo("ses")).length;
  await page.getByRole("button", { name: "Send a sign-in link" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  const link = await eventually(async () => {
    const mails = (await sentTo("ses")).slice(before).map((r) => JSON.stringify(r.body));
    for (const m of mails) {
      const found = new RegExp(`https?:[^"\\s]*?/learn/${subAccountId}/access/[A-Za-z0-9._~-]+`).exec(m.replace(/\\\//g, "/"));
      if (found && m.includes(email)) return found[0];
    }
    return null;
  }, "the sign-in email");
  await page.goto(link);
  await page.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
}

/** Invites someone to the client's team and signs them up through the invite link; returns their email. */
/** Adds `email` to a client account's team (Team → Add user): they're on it at once, with nothing to accept. */
export async function addToTeam(page: Page, subAccountId: string, email: string, { name = "", phone = uniquePhone() } = {}) {
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Add user" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Phone number").fill(phone);
  await dialog.getByRole("button", { name: "Add to team" }).click();
  await expect(dialog).toBeHidden();
}

/** The first sign-in of someone just added: their account is there already (with a password set for it here). */
export async function signInAdded(page: Page, name: string, email: string, password = "e2e-password-1") {
  await eventually(async () => (await db`select 1 from profiles where lower(email) = ${email.toLowerCase()}`)[0], `${email}'s account`);
  await db`update profiles set full_name = ${name} where lower(email) = ${email.toLowerCase()} and nullif(btrim(coalesce(full_name, '')), '') is null`;
  await fetch(`${AUTH_URL}/__set_password`, { method: "POST", body: JSON.stringify({ email, password }) });
  await page.goto("/login?method=password");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login") && u.pathname !== "/");
}

/**
 * An invitation as they were before adding someone put them on the team at once, still to be accepted: to a client
 * account (Contacts only) or an agency (staff). Returns its link's path (/invite/<token>). The app no longer makes
 * these, so it's written straight into the database.
 */
export async function oldInvite(placeId: string, email: string, { phone = uniquePhone(), roleId = null as string | null } = {}) {
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token).digest("hex");
  const [owner] = await db<{ id: string }[]>`select m.user_id as id from agency_members m left join sub_accounts s on s.agency_id = m.agency_id and s.id = ${placeId}
    where (m.agency_id = ${placeId} or s.id is not null) and m.role = 'owner' limit 1`;
  await db.begin(async (tx) => {
    // Made by the owner, as in the app: the database checks a picked role against who gives it.
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: owner!.id, role: "authenticated" })}, true)`;
    await tx`insert into invitations (agency_id, sub_account_id, email, phone, agency_role, sub_account_role, modules, role_id, token_hash, invited_by, expires_at)
    select a.id, s.id, ${email.toLowerCase()}, ${phone}, case when s.id is null then 'staff'::agency_role end, case when s.id is not null then 'user'::sub_account_role end,
      case when s.id is null then '{}'::text[] else '{contacts}'::text[] end, ${roleId}::uuid, ${hash}, ${owner!.id}, now() + interval '7 days'
    from agencies a left join sub_accounts s on s.agency_id = a.id and s.id = ${placeId} where a.id = ${placeId} or s.id = ${placeId}`;
  });
  return `/invite/${token}`;
}

export async function inviteTeammate(page: Page, browser: Browser, subAccountId: string, name: string) {
  const email = `${unique(name.split(" ")[0]!.toLowerCase())}@e2e.test`;
  await addToTeam(page, subAccountId, email, { name });
  const ctx = await browser.newContext();
  await signInAdded(await ctx.newPage(), name, email);
  await ctx.close();
  return email;
}

/**
 * "New file" → Document or Sheet on the Library's first view (docs/SHEETS.md "In the Library"); waits for its editor
 * and returns the new doc's or sheet's id.
 */
export async function newLibraryFile(page: Page, subAccountId: string, kind: "Document" | "Sheet") {
  await page.goto(`/s/${subAccountId}/media`);
  await page.getByRole("button", { name: "New file" }).click();
  await page.getByRole("menuitem", { name: kind, exact: true }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/${kind === "Document" ? "docs" : "sheets"}/[0-9a-f-]{36}$`));
  return page.url().split("/").pop()!;
}

/** Deletes the one doc or sheet under the Library's Archived for good (its menu → Delete forever → confirm). */
export async function deleteForeverFromArchived(page: Page, subAccountId: string) {
  await page.goto(`/s/${subAccountId}/media?archived=1`);
  await page.getByRole("button", { name: /^Actions for / }).first().click();
  await page.getByRole("menuitem", { name: "Delete forever" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete forever" }).click();
  await page.getByText("Nothing archived").waitFor();
}

/** The portal's post box starts folded ("Write something…"): opens it if it isn't open yet. */
export async function openComposer(page: Page) {
  const box = page.getByRole("textbox", { name: "Write a post" });
  if (!(await box.isVisible())) await page.getByText("Write something…").click();
  await expect(box).toBeVisible();
}

/** Automation builder: picks the trigger in the "Choose a trigger" pane by its exact name. */
export async function chooseTrigger(page: Page, label: string) {
  await page.getByLabel("Trigger", { exact: true }).click();
  await page.getByRole("dialog", { name: "Choose a trigger" }).getByRole("menuitem", { name: label, exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Choose a trigger" })).toBeHidden();
}

/**
 * "Open member portal" (docs/COURSES.md "Team in the portal"), which opens the portal in the same tab: clicked in a new
 * tab of the same browser showing `page`'s address, so `page` stays where it is. Returns the tab, on the portal.
 */
export async function openMemberPortal(page: Page) {
  const tab = await page.context().newPage();
  await tab.goto(page.url());
  await tab.getByTestId("open-member-portal").click();
  await tab.waitForURL(/\/learn\//);
  return tab;
}

/**
 * Test clean-up of platform staff rows, past the database's "keep at least one super admin" guard (another spec's
 * owner may already be gone, leaving this one the last). Triggers are off for this one transaction only.
 */
export async function cleanUpPlatformAdmin(userId: string, demoteTo?: "admin" | "support") {
  await db.begin(async (tx) => {
    await tx`set local session_replication_role = replica`;
    if (demoteTo) await tx`update platform_admins set role = ${demoteTo} where user_id = ${userId}`;
    else await tx`delete from platform_admins where user_id = ${userId}`;
  });
}

/** Gives a portal one of the custom theme presets (null: back to the theme from its Branding colours). */
export async function setPortalTheme(subAccountId: string, preset: "warm-beige" | "soft-blush" | "crisp-white" | "futuristic-dark" | null) {
  const theme = preset ? db.json({ preset, colors: {} }) : null;
  const [s] = await db<{ agency_id: string }[]>`select agency_id from sub_accounts where id = ${subAccountId}`;
  await db`insert into portal_settings (agency_id, sub_account_id, portal_id, theme) values (${s!.agency_id}, ${subAccountId}, ${subAccountId}, ${theme})
           on conflict (portal_id) do update set theme = excluded.theme`;
}

/** Pick a preset in a date picker (docs/DATE-RANGES.md): "7d", "today", "last_month", … `label` names the picker. */
export async function pickDates(page: Page, preset: string, label = "Date range") {
  await page.getByRole("button", { name: new RegExp(`^${label}: `) }).click();
  await page.locator(`[data-date-option="${preset}"]`).click();
}

/** Pick a first and a last day (both included) with a date picker's "Custom dates…". */
export async function pickCustomDates(page: Page, from: string, to: string, label = "Date range") {
  await page.getByRole("button", { name: new RegExp(`^${label}: `) }).click();
  await page.getByRole("menuitem", { name: "Custom dates…" }).click();
  const box = page.locator("[data-date-custom]");
  await box.getByLabel("From", { exact: true }).fill(from);
  await box.getByLabel("To", { exact: true }).fill(to);
  await box.getByText("Show these dates").click();
}

/** A finger resting on it (the browser's own touch input), for a message's long-press menu. */
export async function longPress(el: Locator, ms = 550) {
  const page = el.page();
  await el.scrollIntoViewIfNeeded();
  const b = (await el.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: b.x + Math.min(b.width / 2, 60), y: b.y + b.height / 2 }] });
  await page.waitForTimeout(ms);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}
