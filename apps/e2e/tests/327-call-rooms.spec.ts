import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { createInviteLink, db, newWorkspace, signUp, unique } from "./helpers";

// Calls with more people (docs/COMM-HUB.md "Group calls, huddles and team calls"), with real browser-to-browser audio
// (Chromium's fake microphone): a client picks whom to call from the people who take their calls and can't reach anyone
// else; two teammates call each other; a huddle is joined and left, and clients get nothing of it; and the Account
// Manager adds a teammate to a live client call without the first two losing each other.
// Screenshots go to test-results/call-rooms/.
const SHOTS = join(process.cwd(), "test-results", "call-rooms");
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

const dock = (p: Page) => p.locator("[data-call-dock]");
const inPhase = (p: Page, phase: string) => p.locator(`[data-call-dock="${phase}"]`);
const person = (p: Page, id: string) => p.locator(`[data-call-participant="${id}"]`);
const userId = async (email: string) => (await db<{ id: string }[]>`select id from auth.users where email = ${email}`)[0]!.id;

/** Someone on the agency's own team, signed in with their own browser. */
async function teammate(browser: Browser, agencyId: string, name: string) {
  const email = `${unique(name.split(" ")[0]!.toLowerCase())}@e2e.test`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ["microphone"] });
  const page = await ctx.newPage();
  await signUp(page, name, email);
  const id = await userId(email);
  await db`insert into agency_members (agency_id, user_id, role) values (${agencyId}, ${id}, 'staff')`;
  return { page, id };
}
/** Someone on the client's own team, signed in with their own browser. */
async function clientPerson(page: Page, browser: Browser, subAccountId: string, name: string) {
  const email = `${unique(name.split(" ")[0]!.toLowerCase())}@e2e.test`;
  const path = await createInviteLink(page, subAccountId, email);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ["microphone"] });
  const them = await ctx.newPage();
  await signUp(them, name, email);
  await them.goto(path);
  await them.getByRole("button", { name: "Accept invitation" }).click();
  await them.waitForURL(new RegExp(`/s/${subAccountId}`));
  return them;
}
/** "Enable client voice calls", every day, all day. */
const takesCalls = (agencyId: string, id: string, enabled = true) =>
  db`insert into comm_call_settings (agency_id, user_id, enabled, days, from_time, to_time, timezone) values (${agencyId}, ${id}, ${enabled}, '{mon,tue,wed,thu,fri,sat,sun}', '00:00', '23:59', 'Asia/Kolkata')
    on conflict (agency_id, user_id) do update set enabled = excluded.enabled`;
const ownerOf = async (agencyId: string) => (await db<{ user_id: string }[]>`select user_id from agency_members where agency_id = ${agencyId} and role = 'owner'`)[0]!.user_id;
/** Their sound reaches this page: the fake microphone's beeps light the speaking ring. */
const hears = (p: Page, id: string) => expect(p.locator(`[data-call-participant="${id}"][data-state="connected"][data-speaking="true"]`)).toBeVisible({ timeout: 30_000 });
/** One round of a page that isn't on the call, as that person. */
const ask = async (p: Page, roomId: string) => {
  const res = await p.request.post(`/api/comm-calls/rooms/${roomId}`, { headers: { "sec-fetch-site": "same-origin" }, data: { session: crypto.randomUUID() } });
  return res.json();
};

test("a client picks which of the agency's people to call, and only those who take calls", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Picky");
  const owner = await ownerOf(agencyId);
  const cleo = await clientPerson(page, browser, subAccountId, "Cleo Client");
  const asha = await teammate(browser, agencyId, "Asha Closer");
  const mira = await teammate(browser, agencyId, "Mira Buyer");
  await db`insert into projects (agency_id, sub_account_id, name, operator_id) values (${agencyId}, ${subAccountId}, 'Launch', ${owner})`;
  await takesCalls(agencyId, owner);

  // One person takes calls: a direct button, as before.
  await cleo.goto(`/s/${subAccountId}/team-chat`);
  await expect(cleo.locator('[data-call-manager="online"]')).toContainText("Call Account Manager");

  // Two do: a list with their status. Mira, whose calls are off, isn't on it.
  await takesCalls(agencyId, asha.id);
  await db`update comm_call_settings set status = 'busy' where user_id = ${owner}`;
  await takesCalls(agencyId, mira.id, false);
  await cleo.reload();
  await cleo.locator('[data-call-manager="menu"]').click();
  await expect(cleo.locator("[data-call-pick]")).toHaveCount(2);
  await expect(cleo.locator(`[data-call-pick="${owner}"]`)).toContainText("Busy");
  await expect(cleo.locator(`[data-call-pick="${owner}"]`)).toContainText("Your Account Manager");
  await expect(cleo.locator(`[data-call-pick="${asha.id}"]`)).toContainText("Online");
  await shot(cleo, "01-client-picker");

  // The one they pick rings; the others don't.
  await asha.page.goto(`/agency/${agencyId}/chat`);
  await mira.page.goto(`/agency/${agencyId}/chat`);

  // Swapping the id for someone who doesn't take calls (what a changed page could send) is refused by the server.
  let swapped = false;
  await cleo.route(/\/team-chat/, async (route) => {
    const r = route.request();
    const body = r.postData() ?? "";
    if (r.method() === "POST" && body.includes("v=0") && body.includes(asha.id)) {
      swapped = true;
      return route.continue({ postData: body.replaceAll(asha.id, mira.id) });
    }
    await route.continue();
  });
  await cleo.locator(`[data-call-pick="${asha.id}"]`).click();
  await expect.poll(() => swapped, { timeout: 20_000 }).toBe(true);
  await expect(cleo.getByRole("status").filter({ hasText: "You can only call people who take client calls" })).toBeVisible({ timeout: 20_000 });
  expect(await db`select 1 from comm_calls where sub_account_id = ${subAccountId}`).toHaveLength(0);
  await expect(dock(mira.page)).toHaveCount(0);
  await cleo.unrouteAll();

  await cleo.locator('[data-call-manager="menu"]').click();
  await cleo.locator(`[data-call-pick="${asha.id}"]`).click();
  await expect(inPhase(asha.page, "incoming")).toContainText("Cleo Client", { timeout: 20_000 });
  await expect(dock(mira.page)).toHaveCount(0);
  await asha.page.getByRole("button", { name: "Accept" }).click();
  await expect(inPhase(cleo, "connected")).toContainText("Asha Closer", { timeout: 30_000 });
  // The client never gets "+ Add teammate"; Asha does.
  await expect(asha.page.locator("[data-call-add]")).toBeVisible({ timeout: 30_000 });
  await expect(cleo.locator("[data-call-add]")).toHaveCount(0);
  await cleo.getByRole("button", { name: "Hang up" }).click();
  await expect(dock(asha.page)).toHaveCount(0, { timeout: 20_000 });
});

test("teammates call each other and huddle; clients get nothing of it", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Huddly");
  const owner = await ownerOf(agencyId);
  const cleo = await clientPerson(page, browser, subAccountId, "Cleo Client");
  const asha = await teammate(browser, agencyId, "Asha Closer");
  const ravi = await teammate(browser, agencyId, "Ravi Editor");

  // ── A 1:1 call from the direct message ──
  await asha.page.goto(`/agency/${agencyId}/chat`);
  await page.goto(`/agency/${agencyId}/chat?team=dm:${asha.id}`);
  await page.locator(`[data-call-teammate="${asha.id}"]`).click();
  await expect(inPhase(page, "outgoing")).toContainText("Asha Closer");
  await expect(inPhase(asha.page, "incoming")).toContainText("is calling", { timeout: 20_000 });
  await asha.page.getByRole("button", { name: "Accept" }).click();
  await expect(inPhase(page, "connected")).toBeVisible({ timeout: 30_000 });
  await expect(inPhase(asha.page, "connected")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-call-timer]")).toBeVisible();
  await expect(page.locator("[data-call-add]")).toHaveCount(0);
  await asha.page.getByRole("button", { name: "Hang up" }).click();
  await expect(dock(page)).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator('[data-call-line="ended"]')).toContainText("You called Asha", { timeout: 20_000 });

  // Declined: the caller is told.
  await db`update comm_call_rooms set created_at = created_at - interval '10 seconds' where agency_id = ${agencyId}`;
  await page.locator(`[data-call-teammate="${asha.id}"]`).click();
  await inPhase(asha.page, "incoming").getByRole("button", { name: "Decline" }).click({ timeout: 20_000 });
  await expect(page.getByRole("status").filter({ hasText: "can't take the call" })).toBeVisible({ timeout: 20_000 });

  // ── A huddle in Internal Team ──
  await page.goto(`/agency/${agencyId}/chat?team=internal`);
  await asha.page.goto(`/agency/${agencyId}/chat?team=internal`);
  await ravi.page.goto(`/agency/${agencyId}/chat?team=internal`);
  await page.locator("[data-huddle-start]").click();
  await expect(page.locator('[data-call-room="huddle"]')).toContainText("Waiting for others");
  const banner = asha.page.locator("[data-huddle-banner]");
  await expect(banner).toBeVisible({ timeout: 20_000 });
  await shot(asha.page, "02-huddle-banner");
  await banner.locator("[data-huddle-join]").click();
  await hears(page, asha.id);
  await hears(asha.page, owner);
  await ravi.page.locator("[data-huddle-join]").click({ timeout: 20_000 });
  // Everyone hears everyone (each pair has its own connection).
  for (const [p, ids] of [[page, [asha.id, ravi.id]], [asha.page, [owner, ravi.id]], [ravi.page, [owner, asha.id]]] as const) for (const id of ids) await hears(p, id);
  await shot(page, "03-huddle-three");
  await asha.page.locator("[data-call-dock]").getByRole("button", { name: "Mute" }).click();
  await expect(person(page, asha.id).getByLabel("Muted")).toBeVisible({ timeout: 20_000 });

  // The client: nothing on their page, nothing from the server, and no way in.
  const room = (await db<{ id: string; conversation_id: string }[]>`select id, conversation_id from comm_call_rooms where agency_id = ${agencyId} and kind = 'huddle' and ended_at is null`)[0]!;
  await cleo.goto(`/s/${subAccountId}/team-chat`);
  await expect(cleo.locator("[data-huddle-banner], [data-huddle-start], [data-call-dock]")).toHaveCount(0);
  expect(await (await cleo.request.get(`/api/comm-calls/huddle?conversation=${room.conversation_id}`)).json()).toEqual({ huddle: null });
  expect(await ask(cleo, room.id)).toMatchObject({ on: false });
  expect(await (await cleo.request.get("/api/comm-calls/incoming?rooms=1")).json()).toEqual({ calls: [], invites: [] });

  // Leaving: the others go on; the last one out ends it.
  await asha.page.locator("[data-call-dock]").getByRole("button", { name: "Leave" }).click();
  await expect(dock(asha.page)).toHaveCount(0);
  await expect(person(page, asha.id)).toHaveCount(0, { timeout: 20_000 });
  await hears(page, ravi.id);
  await ravi.page.close(); // closing the page leaves too
  await expect(person(page, ravi.id)).toHaveCount(0, { timeout: 20_000 });
  await page.locator("[data-call-dock]").getByRole("button", { name: "Leave" }).click();
  await expect(page.locator("[data-huddle-start]")).toBeVisible({ timeout: 20_000 });
  await expect(banner).toHaveCount(0, { timeout: 20_000 });
});

test("the Account Manager adds a teammate to a live client call, and the call goes on", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Addy");
  const owner = await ownerOf(agencyId);
  const cleo = await clientPerson(page, browser, subAccountId, "Cleo Client");
  const mira = await teammate(browser, agencyId, "Mira Buyer"); // client calls off
  await db`insert into projects (agency_id, sub_account_id, name, operator_id) values (${agencyId}, ${subAccountId}, 'Launch', ${owner})`;
  await takesCalls(agencyId, owner);
  const cleoId = (await db<{ user_id: string }[]>`select user_id from sub_account_members where sub_account_id = ${subAccountId}`)[0]!.user_id;

  await page.goto(`/agency/${agencyId}`);
  await mira.page.goto(`/agency/${agencyId}/chat`);
  await cleo.goto(`/s/${subAccountId}/team-chat`);
  await cleo.locator('[data-call-manager="online"]').click();
  await inPhase(page, "incoming").getByRole("button", { name: "Accept" }).click({ timeout: 20_000 });
  await expect(inPhase(page, "connected")).toBeVisible({ timeout: 30_000 });
  await expect(inPhase(cleo, "connected")).toBeVisible({ timeout: 30_000 });
  const callId = (await db<{ id: string }[]>`select id from comm_calls where sub_account_id = ${subAccountId}`)[0]!.id;

  await expect(cleo.locator("[data-call-add]")).toHaveCount(0);
  await page.locator("[data-call-add]").click();
  await expect(page.locator(`[data-add-person="${mira.id}"]`)).toBeVisible();
  await shot(page, "04-add-teammate");
  await page.locator(`[data-add-person="${mira.id}"]`).click();

  // Mira is told who is adding her to a call with whom; the client doesn't see her ring.
  await expect(inPhase(mira.page, "incoming")).toContainText("is adding you to a call with Addy Clinic", { timeout: 20_000 });
  await expect(person(page, mira.id)).toHaveAttribute("data-state", "ringing", { timeout: 20_000 });
  await expect(person(cleo, owner)).toBeVisible({ timeout: 20_000 });
  await expect(person(cleo, mira.id)).toHaveCount(0);
  await shot(mira.page, "05-being-added");
  await mira.page.getByRole("button", { name: "Accept" }).click();

  // Three people, all hearing each other; the first two kept their own call.
  for (const [p, ids] of [[page, [cleoId, mira.id]], [cleo, [owner, mira.id]], [mira.page, [owner, cleoId]]] as const) for (const id of ids) await hears(p, id);
  expect((await db<{ status: string }[]>`select status from comm_calls where id = ${callId}`)[0]!.status).toBe("accepted");
  await expect(cleo.locator("[data-call-add]")).toHaveCount(0);
  await shot(page, "06-three-agency");
  await shot(cleo, "07-three-client");

  // The Account Manager leaves: the client and Mira stay connected. Mira leaves: the client's call ends too.
  await page.locator("[data-call-dock]").getByRole("button", { name: "Leave" }).click();
  await expect(person(cleo, owner)).toHaveCount(0, { timeout: 20_000 });
  await hears(cleo, mira.id);
  await hears(mira.page, cleoId);
  await mira.page.locator("[data-call-dock]").getByRole("button", { name: "Leave" }).click();
  await expect(dock(cleo)).toHaveCount(0, { timeout: 20_000 });
});
