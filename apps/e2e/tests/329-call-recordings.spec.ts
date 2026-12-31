import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { addToTeam, db, eventually, newWorkspace, sentTo, signUp, unique } from "./helpers";

// Client call recordings (docs/COMM-HUB.md "Call recordings"), with real browser-to-browser audio (Chromium's fake
// microphone): a client call records on its own on the agency's side, with both sides seeing it; the parts are joined
// and transcribed with the agency's own key; the call's line in the agency's Calls tab plays it and shows
// the transcript; the client and another agency get nothing; and the MCP tools read the same. A team call isn't recorded.
// Screenshots go to test-results/call-recordings/.
const SHOTS = join(process.cwd(), "test-results", "call-recordings");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`) });

test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
    ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
  },
  permissions: ["microphone"],
  viewport: { width: 1280, height: 900 },
});

const inPhase = (p: Page, phase: string) => p.locator(`[data-call-dock="${phase}"]`);
const dock = (p: Page) => p.locator("[data-call-dock]");
const mark = (p: Page) => p.locator("[data-call-recording]");

async function person(browser: Browser, name: string) {
  const email = `${unique(name.split(" ")[0]!.toLowerCase())}@e2e.test`;
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ["microphone"] })).newPage();
  await signUp(page, name, email);
  return { page, email, id: (await db<{ id: string }[]>`select id from auth.users where email = ${email}`)[0]!.id };
}

/** A key as the AI settings page would keep it (the e2e app's APP_ENCRYPTION_KEY, servers/env.ts). */
function sealed(plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", Buffer.alloc(32, 7), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
/** The ASR CRM MCP connector, signed in with OAuth as this page's person. */
async function mcp(page: Page, request: APIRequestContext) {
  const { client_id } = await (await request.post("/api/oauth/register", { data: { client_name: "Claude", redirect_uris: [REDIRECT] } })).json();
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest().toString("base64url");
  let hit: URL | null = null;
  await page.route(`${REDIRECT}**`, (route) => ((hit = new URL(route.request().url())), route.fulfill({ status: 200, body: "ok" })));
  await page.goto(`/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s", resource: "http://localhost/api/mcp" })}`);
  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => hit?.searchParams.get("code") ?? "").not.toBe("");
  const { access_token } = await (await request.post("/api/oauth/token", { form: { grant_type: "authorization_code", code: hit!.searchParams.get("code")!, redirect_uri: REDIRECT, client_id, code_verifier: verifier } })).json();
  let id = 0;
  return async <T>(name: string, args: Record<string, unknown>): Promise<T> => {
    const r = await request.post("/api/mcp", {
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", authorization: `Bearer ${access_token}` },
      data: { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } },
    });
    const text = await r.text();
    const { result } = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))!.slice(6)) as { result: { content: { text: string }[]; isError?: boolean } };
    if (result.isError) throw new Error(`${name}: ${result.content[0]!.text}`);
    return JSON.parse(result.content[0]!.text) as T;
  };
}

test("client calls are recorded, transcribed and shown to the agency only", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Recorded");
  const owner = (await db<{ user_id: string }[]>`select user_id from agency_members where agency_id = ${agencyId} and role = 'owner'`)[0]!.user_id;
  await db`insert into projects (agency_id, sub_account_id, name, operator_id) values (${agencyId}, ${subAccountId}, 'Launch', ${owner})`;
  await db`insert into comm_call_settings (agency_id, user_id, enabled, days, from_time, to_time, timezone) values (${agencyId}, ${owner}, true, '{mon,tue,wed,thu,fri,sat,sun}', '00:00', '23:59', 'Asia/Kolkata')`;
  const cleo = await person(browser, "Cleo Client");
  await addToTeam(page, subAccountId, cleo.email);
  await cleo.page.goto(`/s/${subAccountId}`);
  await cleo.page.waitForURL(new RegExp(`/s/${subAccountId}`));

  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  await cleo.page.goto(`/s/${subAccountId}/team-chat`);
  await cleo.page.locator('[data-call-manager="online"]').click();
  await inPhase(page, "incoming").getByRole("button", { name: "Accept" }).click({ timeout: 20_000 });
  await expect(inPhase(page, "connected")).toBeVisible({ timeout: 30_000 });

  // It starts on its own, and both sides see it; only the agency's can stop it.
  await expect(page.locator('[data-call-record="on"]')).toBeVisible({ timeout: 20_000 });
  await expect(mark(page)).toHaveText("Recording");
  await expect(mark(cleo.page)).toHaveText("This call is being recorded", { timeout: 20_000 });
  await expect(cleo.page.locator("[data-call-record]")).toHaveCount(0);
  await shot(page, "01-agency-recording");
  await shot(cleo.page, "02-client-notice");
  await page.getByRole("button", { name: "Minimise" }).first().click();
  await expect(mark(page)).toBeVisible();
  await shot(page, "03-minimised");
  await inPhase(page, "connected").getByRole("button").first().click();

  // Parts are stored while the call goes on. The client can't stop it, or get at it.
  const rec = await eventually(async () => (await db<{ id: string; call_id: string; parts: number }[]>`select id, call_id, parts from comm_call_recordings where sub_account_id = ${subAccountId} and parts >= 2`)[0], "two parts stored", 60_000);
  const api = (p: Page, data: unknown) => p.request.post("/api/comm-calls/recordings", { headers: { "sec-fetch-site": "same-origin" }, data });
  expect((await api(cleo.page, { op: "stop", callId: rec.call_id })).status()).toBe(403);
  expect((await cleo.page.request.get(`/api/comm-calls/recordings/${rec.id}/audio`)).status()).toBe(404);

  // Stop and start again: a second recording; it isn't started on its own after Stop.
  await page.locator('[data-call-record="on"]').click();
  await expect(page.locator('[data-call-record="off"]')).toBeVisible({ timeout: 20_000 });
  await expect(mark(cleo.page)).toHaveCount(0, { timeout: 20_000 });
  await page.waitForTimeout(6000);
  await expect(page.locator('[data-call-record="off"]')).toBeVisible();
  await page.locator('[data-call-record="off"]').click();
  await expect(mark(cleo.page)).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(3000);
  await cleo.page.getByRole("button", { name: "Hang up" }).click();
  await expect(dock(page)).toHaveCount(0, { timeout: 20_000 });

  // In the Calls tab, under the call's own line; a missed call has none. Without an AI key: playable, and it says what to do.
  await db`insert into comm_calls (agency_id, sub_account_id, conversation_id, caller_user_id, callee_user_id, direction, status, end_reason, ended_at, created_at)
    select agency_id, sub_account_id, conversation_id, caller_user_id, callee_user_id, direction, 'missed', 'no_answer', now(), now() - interval '1 day' from comm_calls where id = ${rec.call_id}`;
  await expect(page.getByRole("link", { name: "Call Recordings" })).toHaveCount(0);
  await page.getByRole("link", { name: "Calls", exact: true }).click();
  await expect(page.locator("[data-call-entry]")).toHaveCount(2);
  await expect(page.locator('[data-call-entry="missed"] [data-call-recording-entry]')).toHaveCount(0);
  const entries = page.locator('[data-call-entry="ended"] [data-call-recording-entry]');
  await expect(entries).toHaveCount(2);
  const first = page.locator(`[data-call-recording-entry="${rec.id}"]`);
  await expect(first).toHaveAttribute("data-transcript", "failed", { timeout: 60_000 });
  // A closed row with its length and status; opened, the reason and the player.
  await expect(first).toContainText("Failed");
  await expect(first).not.toContainText("AI settings");
  await first.locator("[data-recording-toggle]").click();
  await expect(first).toContainText("AI settings");
  await expect(entries.locator("[data-recording-toggle][aria-expanded=true]")).toHaveCount(1);
  await expect(page.locator('[data-call-entry="ended"]')).toContainText("Cleo called you");
  await shot(page, "04-calls-tab-no-key");

  // With the agency's own Grok key, Retry works.
  await db`insert into agency_ai_keys (agency_id, provider, encrypted_key, key_hint) values (${agencyId}, 'xai', ${sealed("xai-e2e")}, '…-e2e')`;
  await first.getByRole("button", { name: "Retry" }).click();
  await expect(first).toHaveAttribute("data-transcript", "ready", { timeout: 60_000 });
  const asked = (await sentTo("xai")).filter((r) => r.path === "/v1/stt");
  expect(asked.length).toBeGreaterThan(0);
  await expect(first.locator("[data-call-transcript]")).toContainText("We had twelve new patients this week.");
  await expect(first.locator("[data-call-transcript] li")).toHaveCount(2);
  await first.getByLabel("Find in this transcript").fill("twelve");
  await expect(first.locator("[data-call-transcript] li")).toHaveCount(1);
  await expect(first.locator("mark")).toHaveText("twelve");
  await shot(page, "05-transcript");
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await first.scrollIntoViewIfNeeded();
  await shot(page, "06-transcript-phone-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize(size);

  // The joined file really plays, for as long as the call was recorded.
  const seconds = await first.locator("audio").evaluate(async (el: HTMLAudioElement) => {
    const ctx = new AudioContext();
    const data = await (await fetch(el.src)).arrayBuffer();
    return (await ctx.decodeAudioData(data)).duration;
  });
  const [kept] = await db<{ duration_ms: number }[]>`select duration_ms from comm_call_recordings where id = ${rec.id}`;
  expect(Math.abs(seconds - kept!.duration_ms / 1000)).toBeLessThan(2);
  expect(seconds).toBeGreaterThan(15);

  // The client: the same calls, with nothing of the recordings on the page or by address. Another agency: nothing either.
  await cleo.page.goto(`/s/${subAccountId}/team-chat?view=calls`);
  await expect(cleo.page.locator("[data-call-entry]")).toHaveCount(2);
  await expect(cleo.page.locator("[data-call-recording-entry], audio[controls]")).toHaveCount(0);
  expect(await cleo.page.content()).not.toContain(rec.id);
  expect(await cleo.page.content()).not.toContain("twelve new patients");
  await shot(cleo.page, "07-client-calls-tab");
  expect((await cleo.page.request.get(`/api/comm-calls/recordings/${rec.id}/audio`)).status()).toBe(404);
  const other = await browser.newContext();
  const stranger = await other.newPage();
  const theirs = await newWorkspace(stranger, "Stranger");
  expect((await stranger.request.get(`/api/comm-calls/recordings/${rec.id}/audio`)).status()).toBe(404);

  // Through the MCP connector: the agency reads them; the client and the other agency don't.
  type List = { recordings: { id: string; transcript_status: string; duration_seconds: number; snippet: string | null; participants: { name: string; side: string }[] }[] };
  const mine = await mcp(page, page.request);
  const list = await mine<List>("list_call_recordings", { agency_id: agencyId, sub_account_id: subAccountId });
  expect(list.recordings).toHaveLength(2);
  expect(list.recordings.at(-1)).toMatchObject({ id: rec.id, transcript_status: "ready", snippet: expect.stringContaining("Hello") });
  const one = await mine<{ transcript: string; segments: { speaker: string }[]; participants: { name: string }[] }>("get_call_recording_transcript", { agency_id: agencyId, recording_id: rec.id });
  expect(one.transcript).toContain("twelve new patients");
  expect(one.segments.map((s) => s.speaker)).toEqual(["Speaker 1", "Speaker 2"]);
  expect(one.participants.map((p) => p.name)).toContain("Cleo Client");
  for (const [p, agency] of [[cleo.page, agencyId], [stranger, theirs.agencyId]] as const) {
    const call = await mcp(p, p.request);
    await expect(call("get_call_recording_transcript", { agency_id: agency, recording_id: rec.id })).rejects.toThrow();
    const seen = await call<List>("list_call_recordings", { agency_id: agency }).then((r) => r.recordings, () => []);
    expect(seen).toEqual([]);
  }
});

test("with a teammate added the recording goes on, and when the person recording leaves the teammate's page takes over", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Threeway");
  const owner = (await db<{ user_id: string }[]>`select user_id from agency_members where agency_id = ${agencyId} and role = 'owner'`)[0]!.user_id;
  await db`insert into projects (agency_id, sub_account_id, name, operator_id) values (${agencyId}, ${subAccountId}, 'Launch', ${owner})`;
  await db`insert into comm_call_settings (agency_id, user_id, enabled, days, from_time, to_time, timezone) values (${agencyId}, ${owner}, true, '{mon,tue,wed,thu,fri,sat,sun}', '00:00', '23:59', 'Asia/Kolkata')`;
  const cleo = await person(browser, "Cleo Client");
  const mira = await person(browser, "Mira Buyer");
  await db`insert into agency_members (agency_id, user_id, role) values (${agencyId}, ${mira.id}, 'staff')`;
  await addToTeam(page, subAccountId, cleo.email);
  await cleo.page.goto(`/s/${subAccountId}`);
  await cleo.page.waitForURL(new RegExp(`/s/${subAccountId}`));
  await page.goto(`/agency/${agencyId}/chat`);
  await mira.page.goto(`/agency/${agencyId}/chat`);
  await cleo.page.goto(`/s/${subAccountId}/team-chat`);
  await cleo.page.locator('[data-call-manager="online"]').click();
  await inPhase(page, "incoming").getByRole("button", { name: "Accept" }).click({ timeout: 20_000 });
  await expect(page.locator('[data-call-record="on"]')).toBeVisible({ timeout: 40_000 });
  await page.locator("[data-call-add]").click();
  await page.locator(`[data-add-person="${mira.id}"]`).click();
  await inPhase(mira.page, "incoming").getByRole("button", { name: "Accept" }).click({ timeout: 20_000 });
  await expect(inPhase(mira.page, "connected")).toBeVisible({ timeout: 30_000 });
  // The same recording goes on; the newcomer sees it and could stop it too.
  await expect(mira.page.locator('[data-call-record="on"]')).toBeVisible({ timeout: 20_000 });
  await shot(mira.page, "06-three-people");
  const recordings = () => db<{ id: string; recorder_user_id: string; status: string }[]>`select id, recorder_user_id, status from comm_call_recordings where sub_account_id = ${subAccountId} order by started_at`;
  expect((await recordings()).map((r) => r.recorder_user_id)).toEqual([owner]);
  await expect(page.locator(`[data-call-participant="${mira.id}"][data-state="connected"]`)).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(12_000);

  await page.locator("[data-call-dock]").getByRole("button", { name: "Leave" }).click();
  await eventually(async () => (await recordings()).length === 2, "Mira's page goes on recording", 40_000);
  expect((await recordings()).map((r) => r.recorder_user_id)).toEqual([owner, mira.id]);
  await expect(mark(cleo.page)).toBeVisible({ timeout: 20_000 });
  await mira.page.waitForTimeout(3000);
  await mira.page.locator("[data-call-dock]").getByRole("button", { name: "Leave" }).click();
  await eventually(async () => (await recordings()).every((r) => r.status === "ready"), "both are put together", 60_000);

  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}&tab=calls`);
  await expect(page.locator('[data-call-entry="ended"] [data-call-recording-entry]')).toHaveCount(2);
  for (const name of ["Mira Buyer", "Cleo Client"]) await expect(page.locator("[data-call-recording-entry]").first()).toContainText(name);
});

test("a call between teammates is never recorded, and automatic recording can be turned off", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Private");
  const asha = await person(browser, "Asha Closer");
  await db`insert into agency_members (agency_id, user_id, role) values (${agencyId}, ${asha.id}, 'staff')`;

  // The switch in the Calls tab (owners and team managers): off for the whole agency.
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}&tab=calls`);
  const auto = page.getByRole("switch", { name: /Record client calls automatically/ });
  await expect(auto).toBeChecked();
  await expect(page.getByText("No calls yet")).toBeVisible();
  await auto.click();
  await expect.poll(async () => (await db<{ auto_record: boolean }[]>`select auto_record from comm_call_recording_settings where agency_id = ${agencyId}`)[0]?.auto_record).toBe(false);
  await page.reload();
  await expect(auto).not.toBeChecked();
  await auto.click();
  await expect.poll(async () => (await db<{ auto_record: boolean }[]>`select auto_record from comm_call_recording_settings where agency_id = ${agencyId}`)[0]?.auto_record).toBe(true);

  await asha.page.goto(`/agency/${agencyId}/chat`);
  await page.goto(`/agency/${agencyId}/chat?team=dm:${asha.id}`);
  await page.locator("[data-call-teammate]").first().click();
  await inPhase(asha.page, "incoming").getByRole("button", { name: "Accept" }).click({ timeout: 20_000 });
  await expect(inPhase(page, "connected")).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(6000);
  await expect(mark(page)).toHaveCount(0);
  await expect(page.locator("[data-call-record]")).toHaveCount(0);
  expect(await db`select 1 from comm_call_recordings where agency_id = ${agencyId}`).toHaveLength(0);
});
