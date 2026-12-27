import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createECDH, randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, sentTo, signUp, unique, uniquePhone } from "./helpers";

// Communication Hub Phase C (docs/COMM-HUB.md "Calls, callbacks and voice notes"): calling settings on the Team page,
// "Call Account Manager" in the client's Team Chat, a real in-browser call (WebRTC, with Chromium's fake microphone),
// the Busy fallback (a callback request with its live card, and a recorded voice note), and the Client Hub's card
// actions. Screenshots go to test-results/comm-calls/.
const SHOTS = join(process.cwd(), "test-results", "comm-calls");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`) });

test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
    ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
  },
  permissions: ["microphone"],
});

test("client calls: settings, a call that connects, Busy → callback and voice note, and the Client Hub's card", async ({ page, browser }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { agencyId, subAccountId } = await newWorkspace(page, "Ringo");
  const [owner] = await db<{ user_id: string }[]>`select user_id from agency_members where agency_id = ${agencyId} and role = 'owner'`;

  // A person on the client's own team.
  const email = `${unique("cleo")}@e2e.test`;
  await page.goto(`/s/${subAccountId}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const inv = page.getByRole("dialog");
  await inv.getByLabel("Email").fill(email);
  await inv.getByLabel("Phone number").fill(uniquePhone());
  await inv.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await inv.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ["microphone"] });
  const cleo = await ctx.newPage();
  await signUp(cleo, "Cleo Client", email);
  await cleo.goto(new URL((await linkIn())!).pathname);
  await cleo.getByRole("button", { name: "Accept invitation" }).click();
  await cleo.waitForURL(new RegExp(`/s/${subAccountId}`));

  // No Account Manager yet: no call button.
  await cleo.goto(`/s/${subAccountId}/team-chat`);
  await expect(cleo.getByRole("heading", { name: "Team Chat" })).toBeVisible();
  await expect(cleo.locator("[data-call-manager]")).toHaveCount(0);

  // The owner runs the client's project (their Account Manager) and turns calls on, every day, all day.
  await db`insert into projects (agency_id, sub_account_id, name, operator_id) values (${agencyId}, ${subAccountId}, 'Launch', ${owner!.user_id})`;
  await page.goto(`/agency/${agencyId}/team`);
  const callsCell = page.locator(`[data-call-settings="${owner!.user_id}"]`);
  await expect(callsCell).toContainText("Off");
  const settings = page.getByRole("dialog");
  // Turned on with the default hours: the row shows them at once, no reload.
  await callsCell.click();
  await expect(settings).toContainText("No phone numbers");
  await settings.getByLabel("Enable client voice calls").check();
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(settings).toHaveCount(0);
  await expect(callsCell).toContainText("Mon–Fri");
  // Turned off again: "Off" at once.
  await callsCell.click();
  await expect(settings.getByLabel("Enable client voice calls")).toBeChecked();
  await settings.getByLabel("Enable client voice calls").uncheck();
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(settings).toHaveCount(0);
  await expect(callsCell).toContainText("Off");
  // On, every day, all day.
  await callsCell.click();
  await settings.getByLabel("Enable client voice calls").check();
  for (const d of ["Sat", "Sun"]) await settings.getByRole("button", { name: d, exact: true }).click();
  await settings.getByLabel("From").fill("00:00");
  await settings.getByLabel("To").fill("23:59");
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(settings).toHaveCount(0);
  await expect(callsCell).toContainText("Every day");
  await shot(page, "01-team-calling-settings");

  // ── A call that connects (the owner rings on any agency page) ──
  await page.goto(`/agency/${agencyId}`);
  await cleo.goto(`/s/${subAccountId}/team-chat`);
  const callButton = cleo.locator('[data-call-manager="online"]');
  await expect(callButton).toContainText("Call Account Manager");
  await expect(callButton).toContainText("Online");
  await shot(cleo, "02-client-call-button");
  await callButton.click();
  await expect(cleo.locator('[data-call-dock="outgoing"]')).toContainText("Ringing");
  const ring = page.locator('[data-call-dock="incoming"]');
  await expect(ring).toContainText("Ringo Clinic", { timeout: 20_000 });
  await expect(ring).toContainText("is calling");
  await shot(page, "03-agency-incoming-call");
  await ring.getByRole("button", { name: "Accept" }).click();
  await expect.poll(async () => (await db<{ status: string }[]>`select status from comm_calls where sub_account_id = ${subAccountId} order by created_at desc limit 1`)[0]?.status).toBe("accepted");
  await expect(cleo.locator('[data-call-dock="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-call-dock="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-call-timer]")).toHaveText(/^0:0[0-9]$/);
  await page.getByRole("button", { name: "Mute" }).click();
  await expect(page.getByRole("button", { name: "Unmute" })).toHaveAttribute("aria-pressed", "true");
  await shot(page, "04-agency-connected");
  await cleo.getByRole("button", { name: "Hang up" }).click();
  await expect(page.locator("[data-call-dock]")).toHaveCount(0, { timeout: 20_000 });
  // Why it ended, and whether the audio went through a relay (it didn't: both browsers are on this machine).
  expect((await db<{ status: string; end_reason: string; relayed: boolean | null }[]>`select status, end_reason, relayed from comm_calls where sub_account_id = ${subAccountId} order by created_at desc limit 1`)[0]).toEqual({
    status: "ended",
    end_reason: "hung_up",
    relayed: false,
  });
  expect(await db`select 1 from comm_call_signals s join comm_calls c on c.id = s.call_id where c.sub_account_id = ${subAccountId}`).toHaveLength(0);
  // A notification's "Decline" changes nothing once the call is over, and only same-origin requests are taken.
  const ended = (await db<{ id: string }[]>`select id from comm_calls where sub_account_id = ${subAccountId} order by created_at desc limit 1`)[0]!.id;
  const decline = await page.request.post(`/api/comm-calls/${ended}/decline`, { headers: { "sec-fetch-site": "same-origin" } });
  expect(await decline.json()).toEqual({ status: "ended" });
  expect((await page.request.post(`/api/comm-calls/${ended}/decline`, { headers: { "sec-fetch-site": "cross-site" } })).status()).toBe(403);

  // ── The call screen: minimised to a bar and back, then "Decline with a message" ──
  await db`update comm_calls set created_at = created_at - interval '10 seconds' where sub_account_id = ${subAccountId}`;
  await cleo.locator('[data-call-manager="online"]').click();
  const again = page.locator('[data-call-dock="incoming"]');
  await expect(again).toContainText("Ringo Clinic", { timeout: 20_000 });
  await again.getByRole("button", { name: "Minimise" }).click();
  const bar = page.locator("[data-call-minimised]");
  await expect(bar).toContainText("is calling");
  await shot(page, "04b-agency-call-minimised");
  await bar.locator("button").first().click();
  await expect(again).toBeVisible();
  await again.getByRole("button", { name: "Message" }).click();
  const reply = "I'm in a meeting. I'll call you back.";
  await page.locator("[data-call-replies]").getByRole("button", { name: reply }).click();
  await expect(page.locator("[data-call-dock]")).toHaveCount(0);
  await expect.poll(async () => (await db<{ status: string }[]>`select status from comm_calls where sub_account_id = ${subAccountId} order by created_at desc limit 1`)[0]?.status).toBe("declined");
  await expect.poll(async () => (await db`select 1 from comm_messages m join comm_conversations c on c.id = m.conversation_id where c.sub_account_id = ${subAccountId} and m.body = ${reply}`).length).toBe(1);
  await expect(cleo.getByRole("dialog")).toContainText("can't take your call right now", { timeout: 20_000 });
  await cleo.keyboard.press("Escape");
  await expect(cleo.getByRole("dialog")).toHaveCount(0);

  // ── Busy: the client gets a callback or a voice note instead ──
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${randomBytes(6).toString("hex")}`;
  await db`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (${owner!.user_id}, ${endpoint}, ${ecdh.getPublicKey("base64url")}, ${randomBytes(16).toString("base64url")})`;
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}`);
  await page.locator("[data-call-status]").click();
  await page.getByRole("menuitem", { name: "Busy" }).click();
  await expect(page.locator('[data-call-status="busy"]')).toBeVisible();

  await cleo.reload();
  const busy = cleo.locator('[data-call-manager="busy"]');
  await expect(busy).toContainText("Busy");
  await busy.click();
  const fallback = cleo.getByRole("dialog");
  await expect(fallback).toContainText("can't take your call right now");
  await expect(fallback).toContainText("busy right now");
  await fallback.getByLabel("What's it about?").fill("Questions about the ad budget");
  await shot(cleo, "05-client-fallback-callback");
  await fallback.getByRole("button", { name: "Request callback" }).click();
  await expect(fallback).toContainText("We've let");
  await fallback.getByRole("button", { name: "Done" }).click();
  const messages = cleo.getByTestId("comm-messages");
  await expect(messages.getByText(/^Requested a callback for /)).toBeVisible();
  const cleoCard = messages.locator('[data-callback-card="pending"]');
  await expect(cleoCard).toContainText("Pending");
  // The card's time is the message's (the account's clock, IST), not this device's (UTC in CI).
  const asked = /(\d{1,2}:\d{2} [ap]m)/.exec((await messages.getByText(/^Requested a callback for /).innerText()) ?? "")![1]!;
  await expect(cleoCard).toContainText(`${asked} IST`);
  await expect(cleoCard.getByRole("button", { name: "Call back now" })).toHaveCount(0);
  await expect.poll(async () => (await sentTo("fcm")).filter((r) => r.path.includes(endpoint.split("/").pop()!)).length).toBeGreaterThan(0);

  // A voice note, recorded with the fake microphone.
  await busy.click();
  await fallback.getByRole("tab", { name: "Send a voice note" }).click();
  // No microphone, then a blocked one: each says so in the dialog instead of doing nothing.
  await cleo.evaluate(() => {
    const md = navigator.mediaDevices;
    const real = md.enumerateDevices.bind(md);
    md.enumerateDevices = async () => {
      md.enumerateDevices = real;
      return [{ kind: "videoinput", deviceId: "cam", groupId: "g", label: "" } as MediaDeviceInfo];
    };
  });
  await fallback.getByRole("button", { name: "Start recording" }).click();
  await expect(fallback.getByRole("alert")).toContainText("No microphone was found");
  await cleo.evaluate(() => {
    const md = navigator.mediaDevices;
    const real = md.getUserMedia.bind(md);
    md.getUserMedia = async () => {
      md.getUserMedia = real;
      throw new DOMException("Permission denied", "NotAllowedError");
    };
  });
  await fallback.getByRole("button", { name: "Start recording" }).click();
  await expect(fallback.getByRole("alert")).toContainText("Microphone access is blocked");
  await expect(fallback.locator('[data-voice-recorder="idle"]')).toBeVisible();
  await fallback.getByRole("button", { name: "Start recording" }).click();
  await expect(fallback.locator('[data-voice-recorder="recording"]')).toBeVisible();
  await cleo.waitForTimeout(1500);
  await fallback.getByRole("button", { name: "Stop" }).click();
  await expect(fallback.getByLabel("Your voice note")).toBeVisible();
  await shot(cleo, "06-client-voice-note-preview");
  await fallback.getByRole("button", { name: "Send voice note" }).click();
  await expect(fallback).toContainText("Your voice note is in # General");
  await fallback.getByRole("button", { name: "Done" }).click();
  await expect(messages.locator("[data-comm-voice-note]")).toHaveCount(1);
  // The player keeps its full width in the bubble.
  expect((await messages.locator("[data-comm-voice-note]").boundingBox())!.width).toBeGreaterThan(250);
  const notes = await db<{ mime: string; folder: string; for_user_id: string }[]>`
    select m.mime, f.name as folder, v.for_user_id from comm_voice_notes v join comm_attachments a on a.id = v.attachment_id
    join media_assets m on m.id = a.media_asset_id join media_folders f on f.id = m.folder_id where v.sub_account_id = ${subAccountId}`;
  expect(notes).toEqual([{ mime: "audio/webm", folder: "# General", for_user_id: owner!.user_id }]);
  await shot(cleo, "07-client-chat-with-card-and-voice-note");

  // ── Client Hub: the card's "Schedule" and "Call back now" ──
  await page.reload();
  const hubCard = page.getByTestId("comm-messages").locator("[data-callback-card]");
  await expect(hubCard).toContainText("Callback request");
  await expect(hubCard.getByRole("button", { name: "Call back now" })).toBeVisible();
  await expect(page.getByTestId("comm-messages").locator("[data-comm-voice-note]")).toHaveCount(1);
  await hubCard.getByRole("button", { name: "Schedule" }).click();
  await hubCard.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("comm-messages").locator('[data-callback-card="scheduled"]')).toContainText("Scheduled for");
  await shot(page, "08-agency-callback-card-scheduled");
  await expect(cleo.getByTestId("comm-messages").locator('[data-callback-card="scheduled"]')).toBeVisible({ timeout: 30_000 });

  // "Call back now" rings the client; their answer closes the card.
  await page.getByTestId("comm-messages").locator("[data-callback-card]").getByRole("button", { name: "Call back now" }).click();
  const back = cleo.locator('[data-call-dock="incoming"]');
  await expect(back).toContainText("is calling you back", { timeout: 20_000 });
  await back.getByRole("button", { name: "Accept" }).click();
  await expect.poll(async () => (await db<{ status: string }[]>`select status from comm_callbacks where sub_account_id = ${subAccountId}`)[0]?.status).toBe("done");
  await page.getByRole("button", { name: "Hang up" }).click();
  await expect(cleo.locator("[data-call-dock]")).toHaveCount(0, { timeout: 20_000 });

  // ── Calls both ways: each finished call left a line in # General, for both sides ──
  const hubMessages = page.getByTestId("comm-messages");
  await expect(hubMessages.locator('[data-call-line="ended"]')).toHaveCount(2, { timeout: 20_000 });
  await expect(hubMessages.locator('[data-call-line="declined"]')).toContainText("Declined");
  await expect(messages.locator('[data-call-line="ended"]').first()).toContainText("You called");
  await expect(messages.locator('[data-call-line="declined"]')).toContainText("Declined");

  // The team calls the client from the header: "is calling" (not "calling you back"), and a decline is a line too.
  await db`update comm_calls set created_at = created_at - interval '10 seconds' where sub_account_id = ${subAccountId}`;
  const callClient = page.locator("[data-call-client]");
  if ((await callClient.getAttribute("data-call-client")) === "menu") {
    await callClient.click();
    await page.getByRole("menuitem", { name: /Cleo Client/ }).click();
  } else await callClient.click();
  const direct = cleo.locator('[data-call-dock="incoming"]');
  await expect(direct).toContainText("is calling", { timeout: 20_000 });
  await expect(direct).not.toContainText("you back");
  await direct.getByRole("button", { name: "Decline" }).click();
  await expect(page.locator("[data-call-dock]")).toHaveCount(0, { timeout: 20_000 });
  await expect(hubMessages.locator('[data-call-line="declined"]')).toHaveCount(2, { timeout: 20_000 });
  await expect(messages.locator('[data-call-line="declined"]').last()).toContainText("Declined");
  await shot(page, "09-agency-call-lines");

  // "Call back" on a line rings that client person again.
  await db`update comm_calls set created_at = created_at - interval '10 seconds' where sub_account_id = ${subAccountId}`;
  await hubMessages.locator('[data-call-line="declined"]').last().locator("[data-call-back]").click();
  await expect(direct).toContainText("is calling", { timeout: 20_000 });
  await direct.getByRole("button", { name: "Decline" }).click();
  await expect(page.locator("[data-call-dock]")).toHaveCount(0, { timeout: 20_000 });

  // The Calls tab (team: every call with this client) and the client's own list.
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}&tab=calls`);
  await expect(page.locator("[data-call-entry]")).toHaveCount(5);
  await expect(page.locator("[data-call-entry]").first()).toContainText("You called Cleo");
  await shot(page, "10-agency-calls-tab");
  await cleo.goto(`/s/${subAccountId}/team-chat?view=calls`);
  await expect(cleo.locator("[data-call-entry]")).toHaveCount(5);
  await expect(cleo.locator('[data-call-entry="declined"]').first()).toContainText("called you");
  await shot(cleo, "11-client-calls");

  await ctx.close();
});
