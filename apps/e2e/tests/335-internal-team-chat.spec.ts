import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { createInviteLink, db, newWorkspace, signUp, unique } from "./helpers";

// Team Chat on the agency's own workspace, sub_accounts.kind = 'internal' (docs/COMM-HUB.md "Internal workspaces"), with
// real browser-to-browser audio (Chromium's fake microphone): no Account Manager to call, "My Team" with only the people
// added to the workspace, 1:1 calls, a third person added with +, group calls, huddles and the Calls tab. A client
// account next to it keeps "Call Account Manager" and its Agency team / Client list.
// Screenshots go to test-results/internal-team-chat/.
const SHOTS = join(process.cwd(), "test-results", "internal-team-chat");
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

const dock = (p: Page) => p.locator("[data-call-dock]");
const inPhase = (p: Page, phase: string) => p.locator(`[data-call-dock="${phase}"]`);
const person = (p: Page, id: string) => p.locator(`[data-call-participant="${id}"]`);
const member = (p: Page, id: string) => p.locator(`[data-my-team-member="${id}"]`);
const myTeam = (p: Page) => p.locator("[data-my-team-menu]");
const hears = (p: Page, id: string) => expect(p.locator(`[data-call-participant="${id}"][data-state="connected"][data-speaking="true"]`)).toBeVisible({ timeout: 30_000 });
const leave = (p: Page) => dock(p).getByRole("button", { name: /^(Leave|Hang up)$/ }).click();
/** Calls can't be started twice within 3 seconds. */
const later = (subAccountId: string) => db`update comm_call_rooms set created_at = created_at - interval '10 seconds' where sub_account_id = ${subAccountId}`;

/** Someone added to the account itself, signed in with their own browser. */
async function added(page: Page, browser: Browser, subAccountId: string, name: string) {
  const email = `${unique(name.split(" ")[0]!.toLowerCase())}@e2e.test`;
  const path = await createInviteLink(page, subAccountId, email);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ["microphone", "camera"] });
  const them = await ctx.newPage();
  await signUp(them, name, email);
  await them.goto(path);
  await them.getByRole("button", { name: "Accept invitation" }).click();
  await them.waitForURL(new RegExp(`/s/${subAccountId}`));
  return { page: them, id: (await db<{ id: string }[]>`select id from auth.users where email = ${email}`)[0]!.id };
}
const ownerOf = async (agencyId: string) => (await db<{ user_id: string }[]>`select user_id from agency_members where agency_id = ${agencyId} and role = 'owner'`)[0]!.user_id;
/** An agency-wide operator who was never added to the account. */
async function operator(browser: Browser, agencyId: string, name: string) {
  const email = `${unique("operator")}@e2e.test`;
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await signUp(p, name, email);
  const id = (await db<{ id: string }[]>`select id from auth.users where email = ${email}`)[0]!.id;
  await db`insert into agency_members (agency_id, user_id, role) values (${agencyId}, ${id}, 'staff')`;
  await ctx.close();
  return id;
}

test("My Team lists only the people added to the workspace; a client account keeps Call Account Manager and both sections", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Homebase");
  await db`update agencies set plan = 'unlimited' where id = ${agencyId}`;
  const owner = await ownerOf(agencyId);
  const op = await operator(browser, agencyId, "Omar Operator");
  await db`insert into comm_call_settings (agency_id, user_id, enabled, days, from_time, to_time, timezone) values (${agencyId}, ${owner}, true, '{mon,tue,wed,thu,fri,sat,sun}', '00:00', '23:59', 'Asia/Kolkata')`;
  await db`insert into projects (agency_id, sub_account_id, name, operator_id) values (${agencyId}, ${subAccountId}, 'Launch', ${owner})`;
  const asha = await added(page, browser, subAccountId, "Asha Closer");
  const ben = await added(page, browser, subAccountId, "Ben Setter");
  const base = `/s/${subAccountId}/team-chat`;

  // ── While it's a client account: as it always was ──
  await asha.page.goto(base);
  await expect(asha.page.locator("[data-call-manager]")).toContainText("Call Account Manager");
  await expect(myTeam(asha.page)).toHaveCount(0);
  await asha.page.getByRole("button", { name: "4 people" }).click();
  const list = asha.page.getByRole("menu");
  await expect(list).toContainText("Agency team");
  await expect(list).toContainText("Client");
  await expect(list).toContainText("Omar Operator");
  await shot(asha.page, "01-client-account");
  await asha.page.keyboard.press("Escape");

  // ── The agency's own workspace ──
  await db`update sub_accounts set kind = 'internal' where id = ${subAccountId}`;
  for (const path of [base, `${base}?view=messages`, `${base}?view=calls`, `${base}?dm=${ben.id}`]) {
    await asha.page.goto(path);
    await expect(myTeam(asha.page)).toContainText("My Team");
    await expect(asha.page.locator("[data-my-team-count]")).toHaveText("2");
    await expect(asha.page.locator("[data-call-manager]")).toHaveCount(0);
    await expect(asha.page.getByText(/Account Manager|You and the .* team/)).toHaveCount(0);
  }
  await asha.page.goto(base);
  await expect(asha.page.getByText("Everyone on your team")).toBeVisible();
  await myTeam(asha.page).click();
  await expect(asha.page.locator("[data-my-team-member]")).toHaveCount(2);
  await expect(member(asha.page, ben.id)).toContainText("Ben Setter");
  await expect(member(asha.page, asha.id)).toContainText("(you)");
  await expect(asha.page.getByRole("menu")).not.toContainText(/Agency team|Client|Omar/);
  await shot(asha.page, "02-my-team");
  // Message goes to a private chat with them.
  await asha.page.locator(`[data-my-team-message="${ben.id}"]`).click();
  await asha.page.waitForURL(new RegExp(`dm=${ben.id}`));
  await expect(asha.page.getByRole("heading", { name: "Ben Setter" })).toBeVisible();

  // The Messages list and @mentions have the same people.
  await asha.page.goto(`${base}?view=messages`);
  await expect(asha.page.locator("[data-client-dm]")).toHaveCount(1);
  await expect(asha.page.locator(`[data-client-dm="${ben.id}"]`)).toBeVisible();
  expect((await asha.page.goto(`${base}?dm=${op}`))!.status()).toBe(404);
  await asha.page.goto(base);
  const box = asha.page.getByRole("textbox", { name: /^Message/ }).last();
  await box.pressSequentially("@o");
  await expect(asha.page.getByRole("listbox")).toHaveCount(0);
  await box.fill("");
  await box.pressSequentially("@b");
  await expect(asha.page.getByRole("option", { name: /Ben Setter/ })).toBeVisible();
  await expect(asha.page.getByRole("option")).toHaveCount(1);

  // The owner, in the Client Hub: the same team, and no client to call.
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  await expect(page.locator("[data-my-team-count]")).toHaveText("2");
  await expect(page.locator("[data-call-client]")).toHaveCount(0);
  await shot(page, "03-client-hub");
  // Added to the workspace by the owner, the operator is on the list too.
  await db`insert into memberships (user_id, agency_id, sub_account_id, role_id) select ${op}, ${agencyId}, ${subAccountId}, id from roles where key = 'agency_staff' and agency_id is null`;
  await asha.page.goto(base);
  await expect(asha.page.locator("[data-my-team-count]")).toHaveText("3");
  await myTeam(asha.page).click();
  await expect(member(asha.page, op)).toContainText("Omar Operator");
});

test("1:1 calls, adding people with +, group calls and huddles between the workspace's team", async ({ page, browser }) => {
  test.setTimeout(420_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Callbase");
  await db`update agencies set plan = 'unlimited' where id = ${agencyId}`;
  await operator(browser, agencyId, "Omar Operator");
  const asha = await added(page, browser, subAccountId, "Asha Closer");
  const ben = await added(page, browser, subAccountId, "Ben Setter");
  const cara = await added(page, browser, subAccountId, "Cara Ops");
  await db`update sub_accounts set kind = 'internal' where id = ${subAccountId}`;
  const base = `/s/${subAccountId}/team-chat`;
  await asha.page.goto(base);
  await ben.page.goto(`/s/${subAccountId}/dashboard`); // rings on any page
  await cara.page.goto(base);

  // ── 1:1 ──
  await myTeam(asha.page).click();
  await asha.page.locator(`[data-my-team-call="${ben.id}"]`).click();
  await expect(inPhase(asha.page, "outgoing")).toContainText("Ben Setter");
  await expect(asha.page.locator("[data-call-add]")).toHaveCount(0);
  await expect(inPhase(ben.page, "incoming")).toContainText("is calling", { timeout: 20_000 });
  await ben.page.getByRole("button", { name: "Accept" }).click();
  for (const p of [asha.page, ben.page]) await expect(inPhase(p, "connected")).toBeVisible({ timeout: 30_000 });
  await expect(asha.page.locator("[data-call-timer]")).toBeVisible();
  await shot(asha.page, "04-one-to-one");

  // ── + Add people: Ben, who was called, adds Cara; it becomes a group call ──
  await expect(ben.page.locator("[data-call-add]")).toContainText("Add people", { timeout: 20_000 });
  await ben.page.locator("[data-call-add]").click();
  await expect(ben.page.locator("[data-add-person]")).toHaveCount(1);
  await expect(ben.page.locator("[data-add-people]")).not.toContainText(/Omar|Your team|Client/);
  await shot(ben.page, "05-add-people");
  await ben.page.locator(`[data-add-person="${cara.id}"]`).click();
  await expect(inPhase(cara.page, "incoming")).toContainText("is inviting you to a group call", { timeout: 20_000 });
  await expect(person(asha.page, cara.id)).toHaveAttribute("data-state", "ringing", { timeout: 20_000 });
  await cara.page.getByRole("button", { name: "Accept" }).click();
  for (const [p, ids] of [[asha.page, [ben.id, cara.id]], [ben.page, [asha.id, cara.id]], [cara.page, [asha.id, ben.id]]] as const) for (const id of ids) await hears(p, id);
  await expect(asha.page.locator('[data-call-room="group"]')).toBeVisible();
  await shot(asha.page, "06-group-of-three");
  await dock(cara.page).getByRole("button", { name: "Mute" }).click();
  await expect(person(asha.page, cara.id).getByLabel("Muted")).toBeVisible({ timeout: 20_000 });
  // The one who started it leaves; the other two go on, and it ends when one is left.
  await leave(asha.page);
  await expect(person(ben.page, asha.id)).toHaveCount(0, { timeout: 20_000 });
  await hears(cara.page, ben.id);
  await leave(ben.page);
  await expect(dock(cara.page)).toHaveCount(0, { timeout: 20_000 });

  // ── A group call from the start: one declines, one joins ──
  await later(subAccountId);
  await myTeam(asha.page).click();
  await asha.page.locator("[data-my-team-group]").click();
  await expect(asha.page.locator("[data-group-pick]")).toHaveCount(2);
  for (const id of [ben.id, cara.id]) await asha.page.locator(`[data-group-pick="${id}"]`).check();
  await shot(asha.page, "07-group-call-picker");
  await asha.page.locator("[data-group-start]").click();
  await expect(inPhase(asha.page, "outgoing")).toBeVisible();
  await inPhase(ben.page, "incoming").getByRole("button", { name: "Decline" }).click({ timeout: 20_000 });
  await expect(person(asha.page, ben.id)).toHaveAttribute("data-state", "declined", { timeout: 20_000 });
  await inPhase(cara.page, "incoming").getByRole("button", { name: "Accept" }).click({ timeout: 20_000 });
  await hears(asha.page, cara.id);
  await leave(cara.page);
  await expect(dock(asha.page)).toHaveCount(0, { timeout: 20_000 });

  // ── A huddle: Cara joins from the banner, Ben is rung in with + ──
  await myTeam(asha.page).click();
  await asha.page.locator("[data-my-team-huddle]").click();
  await expect(asha.page.locator('[data-call-room="huddle"]')).toContainText("Waiting for others");
  await cara.page.locator("[data-huddle-join]").click({ timeout: 20_000 });
  await hears(asha.page, cara.id);
  await asha.page.locator("[data-call-add]").click();
  await asha.page.locator(`[data-add-person="${ben.id}"]`).click();
  await expect(inPhase(ben.page, "incoming")).toContainText("is inviting you to a huddle", { timeout: 20_000 });
  await ben.page.getByRole("button", { name: "Accept" }).click();
  await hears(ben.page, cara.id);
  await hears(ben.page, asha.id);
  await shot(ben.page, "08-huddle");
  for (const p of [asha.page, ben.page, cara.page]) await leave(p);
  for (const p of [asha.page, ben.page, cara.page]) await expect(dock(p)).toHaveCount(0, { timeout: 20_000 });

  // ── Calls: the huddle, the group calls, with Call back ──
  await ben.page.goto(`${base}?view=calls`);
  await expect(ben.page.locator("[data-workspace-call]")).toHaveCount(3);
  await expect(ben.page.locator('[data-workspace-call="huddle"]')).toContainText("Huddle with Asha and Cara");
  await expect(ben.page.locator('[data-workspace-call="group"]').last()).toContainText("Group call with Asha and Cara");
  await shot(ben.page, "09-calls");
  await later(subAccountId);
  await ben.page.locator('[data-workspace-call="group"]').last().locator("[data-call-back]").click();
  await expect(inPhase(asha.page, "incoming")).toContainText("is inviting you to a group call", { timeout: 20_000 });
  await expect(inPhase(cara.page, "incoming")).toBeVisible({ timeout: 20_000 });
  await dock(ben.page).getByRole("button", { name: "Cancel" }).click();
  await expect(dock(asha.page)).toHaveCount(0, { timeout: 20_000 });

  // On a phone the button and the menu still fit.
  await asha.page.setViewportSize({ width: 390, height: 844 });
  await asha.page.goto(base);
  await myTeam(asha.page).click();
  await expect(asha.page.locator(`[data-my-team-video="${ben.id}"]`)).toBeInViewport();
  await shot(asha.page, "10-phone");
});
