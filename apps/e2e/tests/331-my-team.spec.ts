import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { createInviteLink, db, newWorkspace, signUp, unique } from "./helpers";

// Team Chat's two tabs in a client account (docs/COMM-HUB.md "My team"): Agency, the shared chat as it always was, on
// the left and open by default, and My team, the account's own private chats
// (channels its admins make with chosen members, direct messages, threads, reactions, files, 1:1 voice and video calls
// and huddles, all with Chromium's fake microphone and camera). The
// agency's owner gets nothing of My team: no tab, no page, no feed, no call. Screenshots go to test-results/my-team/.
const SHOTS = join(process.cwd(), "test-results", "my-team");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`) });

test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
    ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
  },
  permissions: ["microphone", "camera"],
  viewport: { width: 1280, height: 900 },
});

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64");

const tab = (p: Page, key: "team" | "agency") => p.locator(`[data-team-chat-tab="${key}"]`);
const rail = (p: Page) => p.locator("[data-my-team-rail]");
const messages = (p: Page) => p.getByTestId("comm-messages");
const row = (p: Page, text: string) => messages(p).locator("[data-message-id]").filter({ hasText: text });
const dock = (p: Page) => p.locator("[data-call-dock]");
const inPhase = (p: Page, phase: string) => p.locator(`[data-call-dock="${phase}"]`);
const hears = (p: Page, id: string) => expect(p.locator(`[data-call-participant="${id}"][data-state="connected"][data-speaking="true"]`)).toBeVisible({ timeout: 30_000 });
/** The other side's camera reaches this page: its picture has a size and plays. */
const sees = (p: Page, label: string) =>
  expect.poll(() => p.getByLabel(label).evaluate((v: HTMLVideoElement) => v.videoWidth > 2 && v.currentTime > 0).catch(() => false), { timeout: 30_000 }).toBe(true);

/** One of the client account's own people, signed in with their own browser. */
async function person(page: Page, browser: Browser, subAccountId: string, name: string, role: "admin" | "user" = "user") {
  const email = `${unique(name.split(" ")[0]!.toLowerCase())}@e2e.test`;
  const path = await createInviteLink(page, subAccountId, email);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ["microphone", "camera"] });
  const them = await ctx.newPage();
  await signUp(them, name, email);
  await them.goto(path);
  await them.getByRole("button", { name: "Accept invitation" }).click();
  await them.waitForURL(new RegExp(`/s/${subAccountId}`));
  const id = (await db<{ id: string }[]>`select id from auth.users where email = ${email}`)[0]!.id;
  if (role === "admin") await db`update sub_account_members set role = 'admin' where sub_account_id = ${subAccountId} and user_id = ${id}`;
  return { page: them, id };
}
async function send(p: Page, text: string) {
  const box = p.getByRole("textbox", { name: /^Message/ }).last();
  await box.fill(text);
  await box.press("Enter");
  await expect(row(p, text)).toBeVisible();
}

test("My team: channels, direct messages, threads and reactions, private to the account's own people", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Teamly");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`; // room for three people
  const base = `/s/${subAccountId}/team-chat`;
  const boss = await person(page, browser, subAccountId, "Bela Boss", "admin");
  const mia = await person(page, browser, subAccountId, "Mia Front");
  const raj = await person(page, browser, subAccountId, "Raj Back");

  // ── Two tabs: Agency, on the left and open by default, is the chat as it was; My team starts empty: no channel for
  // everyone is made ──
  await boss.page.goto(`/s/${subAccountId}/dashboard`);
  await boss.page.getByRole("link", { name: /^Team Chat/ }).first().click();
  await boss.page.waitForURL((url) => url.pathname === base && !url.search);
  await expect(boss.page.locator("[data-team-chat-tab]")).toHaveText([/Agency/, /My team/]);
  await expect(tab(boss.page, "agency")).toHaveAttribute("aria-current", "page");
  await expect(boss.page.getByRole("heading", { name: "Team Chat" })).toBeVisible();
  await tab(boss.page, "team").click();
  await expect(tab(boss.page, "team")).toHaveAttribute("aria-current", "page");
  await expect(boss.page.locator("[data-my-team-empty]")).toContainText("No channels yet");
  await expect(rail(boss.page).locator("[data-my-channel]")).toHaveCount(0);
  await expect(rail(boss.page).locator("[data-my-teammate]")).toHaveCount(2);
  expect(await db`select 1 from comm_conversations where sub_account_id = ${subAccountId} and kind in ('account_group', 'account_dm')`).toHaveLength(0);
  await shot(boss.page, "01-empty");

  // Someone who isn't an owner or admin can't make channels. (The short address opens My team too.)
  await mia.page.goto(`${base}/my-team`);
  await expect(tab(mia.page, "team")).toHaveAttribute("aria-current", "page");
  await expect(rail(mia.page)).toBeVisible();
  await expect(mia.page.getByRole("button", { name: "New channel" })).toHaveCount(0);

  // ── A channel with chosen members ──
  await boss.page.getByRole("button", { name: "New channel" }).first().click();
  const dialog = boss.page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("sales");
  await dialog.locator(`[data-pick-member="${mia.id}"] input`).check();
  await shot(boss.page, "02-new-channel");
  await dialog.getByRole("button", { name: "Create channel" }).click();
  await boss.page.waitForURL(/channel=/);
  const channel = new URL(boss.page.url()).searchParams.get("channel")!;
  await expect(boss.page.getByRole("heading", { name: "#sales" })).toBeVisible();
  await send(boss.page, "Numbers are up this week");

  // Mia has it, unread, without a reload; Raj, who wasn't picked, has nothing.
  await expect(rail(mia.page).locator(`[data-my-channel="${channel}"]`)).toContainText("Numbers are up", { timeout: 20_000 });
  await expect(tab(mia.page, "team").getByLabel("1 unread")).toBeVisible();
  await raj.page.goto(`${base}?tab=team`);
  await expect(raj.page.locator("[data-my-team-empty]")).toContainText("not in any channels yet");
  expect((await raj.page.goto(`${base}?tab=team&channel=${channel}`))!.status()).toBe(404);

  // ── A thread and reactions ──
  await rail(mia.page).locator(`[data-my-channel="${channel}"]`).click();
  await expect(row(mia.page, "Numbers are up")).toBeVisible();
  await expect(tab(mia.page, "team").getByLabel(/unread/)).toHaveCount(0, { timeout: 20_000 });
  await row(mia.page, "Numbers are up").hover();
  await row(mia.page, "Numbers are up").getByRole("button", { name: "Add a reaction" }).click();
  await mia.page.locator("[data-reaction-picker]").getByText("🎉", { exact: true }).click();
  await expect(row(mia.page, "Numbers are up").locator('[data-reaction="🎉"]')).toHaveAttribute("aria-pressed", "true");
  await expect(row(boss.page, "Numbers are up").locator('[data-reaction="🎉"]')).toBeVisible({ timeout: 20_000 });
  await row(boss.page, "Numbers are up").locator('[data-reaction="🎉"]').click();
  await expect(row(boss.page, "Numbers are up").locator('[data-reaction="🎉"]')).toContainText("2");
  await row(mia.page, "Numbers are up").hover();
  await row(mia.page, "Numbers are up").getByRole("button", { name: "Reply in thread" }).click();
  const thread = mia.page.getByRole("complementary", { name: "Thread" });
  await thread.getByPlaceholder("Reply…").fill("Great, by how much?");
  await thread.getByPlaceholder("Reply…").press("Enter");
  await expect(thread.getByText("Great, by how much?")).toBeVisible();
  await expect(row(boss.page, "Numbers are up").getByRole("button", { name: "1 reply" })).toBeVisible({ timeout: 20_000 });
  await shot(mia.page, "03-thread");

  // ── A direct message ──
  await mia.page.goto(`${base}?tab=team`);
  await rail(mia.page).locator(`[data-my-teammate="${raj.id}"]`).click();
  await expect(mia.page.getByRole("heading", { name: "Raj Back" })).toBeVisible();
  await send(mia.page, "Lunch at one?");
  const dm = (await db<{ id: string }[]>`select id from comm_conversations where sub_account_id = ${subAccountId} and kind = 'account_dm'`)[0]!.id;
  await raj.page.goto(`${base}?tab=team`);
  await expect(rail(raj.page).locator(`[data-my-teammate="${mia.id}"]`)).toContainText("Lunch at one?");
  await rail(raj.page).locator(`[data-my-teammate="${mia.id}"]`).click();
  await expect(row(raj.page, "Lunch at one?")).toBeVisible();

  // An image, which only the two of them can open (not the agency, not even someone else on the account).
  await raj.page.locator('input[type="file"]').first().setInputFiles({ name: "menu.png", mimeType: "image/png", buffer: PNG });
  await expect(raj.page.getByRole("list", { name: "Files to send" })).toContainText("menu.png");
  await raj.page.getByRole("button", { name: "Send" }).first().click();
  await expect(messages(raj.page).getByRole("img", { name: "menu.png" })).toBeVisible({ timeout: 20_000 });
  const [file] = await db<{ id: string }[]>`select a.id from comm_attachments a join comm_messages m on m.id = a.message_id where m.conversation_id = ${dm}`;
  const open = async (p: Page) => (await p.request.get(`/api/comm-hub/files/${file!.id}`, { maxRedirects: 0 })).status();
  expect(await open(mia.page)).toBeLessThan(400);
  expect([await open(boss.page), await open(page)]).toEqual([404, 404]);

  // ── Its owner and admins manage channels: renamed, someone taken out, archived and brought back ──
  await boss.page.getByRole("button", { name: "Channel settings" }).click();
  await boss.page.getByRole("dialog").getByLabel("Name").fill("deals");
  await boss.page.getByRole("dialog").locator(`[data-pick-member="${raj.id}"] input`).check();
  await boss.page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(boss.page.getByRole("heading", { name: "#deals" })).toBeVisible({ timeout: 20_000 });
  await expect(rail(raj.page).locator(`[data-my-channel="${channel}"]`)).toContainText("deals", { timeout: 20_000 });
  await boss.page.getByRole("button", { name: "Manage channels" }).click();
  await boss.page.getByRole("button", { name: "Archive #deals" }).click();
  await expect(boss.page.getByRole("button", { name: "Bring back #deals" })).toBeVisible();
  await expect(rail(raj.page).locator(`[data-my-channel="${channel}"]`)).toHaveCount(0, { timeout: 20_000 });
  await boss.page.getByRole("button", { name: "Bring back #deals" }).click();
  await expect(boss.page.getByRole("button", { name: "Archive #deals" })).toBeVisible();

  // ── The agency's owner: no tab, no page, nothing from the server, not even with the ids ──
  await page.goto(base);
  await expect(page.getByRole("heading", { name: "Team Chat" })).toBeVisible();
  await expect(page.locator("[data-team-chat-tabs]")).toHaveCount(0);
  for (const path of [`?tab=team`, `/my-team`, `?tab=team&channel=${channel}`, `?tab=team&with=${mia.id}`]) expect((await page.goto(base + path))!.status(), path).toBe(404);
  expect((await page.request.get(`/api/comm-hub/my-team?account=${subAccountId}`)).status()).toBe(404);
  for (const id of [channel, dm]) {
    const [topic] = await db<{ id: string }[]>`select id from comm_topics where conversation_id = ${id}`;
    expect((await page.request.get(`/api/comm-hub/feed?conversation=${id}&topic=${topic!.id}`)).status()).toBe(404);
  }
  const railOfAgency = await (await page.request.get(`/api/comm-hub/rail?agency=${agencyId}`)).text();
  for (const secret of ["Numbers are up", "Lunch at one", "deals", channel, dm]) expect(railOfAgency).not.toContain(secret);
  expect(await (await page.request.get(`/api/comm-hub/search?agency=${agencyId}&q=Numbers`)).text()).not.toContain("Numbers are up");

  // ── On a phone, light and dark: the list, then the chat with a way back ──
  await mia.page.setViewportSize({ width: 390, height: 844 });
  for (const scheme of ["light", "dark"] as const) {
    await mia.page.emulateMedia({ colorScheme: scheme });
    await mia.page.goto(`${base}?tab=team`);
    await expect(rail(mia.page)).toBeVisible();
    await expect(mia.page.locator("[data-team-chat-tab]")).toHaveText([/Agency/, /My team/]);
    expect(await mia.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot(mia.page, `04-phone-list-${scheme}`);
    await rail(mia.page).locator(`[data-my-channel="${channel}"]`).click();
    await expect(row(mia.page, "Numbers are up")).toBeVisible();
    await expect(rail(mia.page)).toBeHidden();
    expect(await mia.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot(mia.page, `05-phone-chat-${scheme}`);
    await mia.page.getByRole("link", { name: "All chats" }).click();
    await expect(rail(mia.page)).toBeVisible();
  }
});

test("My team calls: 1:1 voice and video, and a huddle, which the agency can't see or join", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Ringly");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`; // room for three people
  const base = `/s/${subAccountId}/team-chat`;
  const boss = await person(page, browser, subAccountId, "Bela Boss", "admin");
  const mia = await person(page, browser, subAccountId, "Mia Front");
  const raj = await person(page, browser, subAccountId, "Raj Back");

  // ── A video call from the direct message; the other person answers and turns their camera on too ──
  await mia.page.goto(`${base}?tab=team`);
  await boss.page.goto(`${base}?tab=team&with=${mia.id}`);
  await boss.page.locator(`[data-video-call="${mia.id}"]`).click();
  await expect(inPhase(mia.page, "incoming")).toContainText("Bela Boss", { timeout: 20_000 });
  await mia.page.getByRole("button", { name: "Accept" }).click();
  await expect(inPhase(boss.page, "connected")).toBeVisible({ timeout: 30_000 });
  await expect(inPhase(mia.page, "connected")).toBeVisible({ timeout: 30_000 });
  await sees(mia.page, "Bela Boss's video");
  await dock(mia.page).getByRole("button", { name: "Video", exact: true }).click();
  await sees(boss.page, "Mia Front's video");
  await shot(boss.page, "06-video-call");
  await dock(boss.page).getByRole("button", { name: "Stop video" }).click();
  await expect(mia.page.getByLabel("Bela Boss's video")).toHaveCount(0, { timeout: 20_000 });

  // Never recorded, and the agency can't join it by its id.
  await expect(dock(boss.page).locator("[data-call-record], [data-call-add], [data-call-recording]")).toHaveCount(0);
  const ask = async (p: Page, roomId: string) => {
    const res = await p.request.post(`/api/comm-calls/rooms/${roomId}`, { headers: { "sec-fetch-site": "same-origin" }, data: { session: crypto.randomUUID() } });
    return { status: res.status(), body: await res.text() };
  };
  const [direct] = await db<{ id: string }[]>`select id from comm_call_rooms where sub_account_id = ${subAccountId} and kind = 'direct'`;
  const refused = (r: { status: number; body: string }) => expect(r.status === 403 || r.status === 404 || JSON.parse(r.body).on === false, JSON.stringify(r)).toBe(true);
  refused(await ask(page, direct!.id));
  refused(await ask(raj.page, direct!.id));
  await dock(mia.page).getByRole("button", { name: "Hang up" }).click();
  await expect(dock(boss.page)).toHaveCount(0, { timeout: 20_000 });
  await expect(boss.page.locator('[data-call-line="ended"]')).toContainText("You called Mia", { timeout: 20_000 });

  // ── A huddle with three people in a channel ──
  await boss.page.getByRole("button", { name: "New channel" }).first().click();
  await boss.page.getByRole("dialog").getByLabel("Name").fill("standup");
  for (const p of [mia, raj]) await boss.page.getByRole("dialog").locator(`[data-pick-member="${p.id}"] input`).check();
  await boss.page.getByRole("dialog").getByRole("button", { name: "Create channel" }).click();
  await boss.page.waitForURL(/channel=/);
  const channel = new URL(boss.page.url()).searchParams.get("channel")!;
  for (const p of [mia, raj]) await p.page.goto(`${base}?tab=team&channel=${channel}`);
  await boss.page.locator("[data-huddle-start]").click();
  await expect(boss.page.locator('[data-call-room="huddle"]')).toContainText("Waiting for others");
  for (const p of [mia, raj]) await p.page.locator("[data-huddle-join]").click({ timeout: 20_000 });
  for (const [p, ids] of [[boss.page, [mia.id, raj.id]], [mia.page, [boss.id, raj.id]], [raj.page, [boss.id, mia.id]]] as const) for (const id of ids) await hears(p, id);
  await dock(raj.page).getByRole("button", { name: "Video", exact: true }).click();
  await sees(boss.page, "Raj Back's video");
  await sees(mia.page, "Raj Back's video");
  await shot(boss.page, "07-huddle-three");
  await expect(dock(boss.page).locator("[data-call-record], [data-call-recording]")).toHaveCount(0);

  const [huddle] = await db<{ id: string }[]>`select id from comm_call_rooms where conversation_id = ${channel} and kind = 'huddle' and ended_at is null`;
  expect(await (await page.request.get(`/api/comm-calls/huddle?conversation=${channel}`)).json()).toEqual({ huddle: null });
  refused(await ask(page, huddle!.id));
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  await expect(page.locator("[data-huddle-banner], [data-call-dock]")).toHaveCount(0);
  expect(await db`select 1 from comm_call_recordings where agency_id = ${agencyId}`).toHaveLength(0);

  for (const p of [mia, raj, boss]) await dock(p.page).getByRole("button", { name: "Leave" }).click();
  await expect(boss.page.locator("[data-huddle-start]")).toBeVisible({ timeout: 20_000 });
});

test("An internal workspace has one Team Chat without the two tabs; a client account keeps them", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { subAccountId } = await newWorkspace(page, "Inhouse");
  const base = `/s/${subAccountId}/team-chat`;
  // On this account only, not on the agency's team.
  const mia = (await person(page, browser, subAccountId, "Mia Front")).page;
  const feed = async () => (await mia.request.get(`/api/comm-hub/my-team?account=${subAccountId}`)).status();

  await mia.goto(base);
  await expect(mia.locator("[data-team-chat-tab]")).toHaveText([/Agency/, /My team/]);
  expect((await mia.goto(`${base}?tab=team`))!.status()).toBe(200);
  await expect(rail(mia)).toBeVisible();
  expect(await feed()).toBe(200);

  await db`update sub_accounts set kind = 'internal' where id = ${subAccountId}`;
  for (const path of [base, `${base}?view=messages`, `${base}?view=calls`]) {
    expect((await mia.goto(path))!.status()).toBe(200);
    await expect(mia.getByRole("heading", { name: "Team Chat" })).toBeVisible();
    await expect(mia.locator("[data-team-chat-tab]")).toHaveCount(0);
  }
  await mia.goto(base);
  await send(mia, "Morning all");
  await shot(mia, "08-internal-workspace");
  for (const path of [`${base}?tab=team`, `${base}/my-team`]) expect((await mia.goto(path))!.status()).toBe(404);
  expect(await feed()).toBe(404);
});
