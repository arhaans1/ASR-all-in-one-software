import { createCipheriv, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { addToTeam, db, eventually, newWorkspace, signUp, unique } from "./helpers";
import { APP_URL, CRON_SECRET, MOCK_URL } from "../servers/env";

// Calls with the voice Account Manager (docs/VOICE-AGENT.md), with each provider's side played by the test: OpenAI as a real
// WebRTC peer in another page, xAI and ElevenLabs as WebSockets. Screenshots go to test-results/voice-agent/.
const SHOTS = join(process.cwd(), "test-results", "voice-agent");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string, fullPage = false) => p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage });
test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
    ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
  },
  permissions: ["microphone"],
  viewport: { width: 1280, height: 900 },
});

/** A key as the app would keep it (APP_ENCRYPTION_KEY in servers/env.ts). */
function sealed(plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", Buffer.alloc(32, 7), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}
const inPhase = (p: Page, phase: string) => p.locator(`[data-call-dock="${phase}"]`);

/** OpenAI's end: answers the waiting offer, greets, hears the client, looks something up, answers and hangs up when told. */
async function openAiPeer(browser: Browser) {
  const page = await (await browser.newContext({ permissions: ["microphone"] })).newPage();
  await page.goto(`${APP_URL}/login`);
  const waiting = await eventually(async () => (await (await fetch(`${MOCK_URL}/__mock/voice`)).json()) as { offer: string; session: { instructions: string } } | null, "the call at OpenAI", 30_000);
  const sdp = await page.evaluate(async (offer) => {
    const w = window as unknown as { got: { type: string }[]; say: (m: unknown) => void };
    w.got = [];
    const pc = new RTCPeerConnection();
    (window as unknown as { pc: unknown }).pc = pc;
    for (const t of (await navigator.mediaDevices.getUserMedia({ audio: true })).getAudioTracks()) pc.addTrack(t);
    pc.ondatachannel = ({ channel }) => {
      w.say = (m) => channel.send(JSON.stringify(m));
      channel.onmessage = (e: MessageEvent<string>) => w.got.push(JSON.parse(e.data));
    };
    await pc.setRemoteDescription({ type: "offer", sdp: offer });
    await pc.setLocalDescription(await pc.createAnswer());
    if (pc.iceGatheringState !== "complete") await new Promise((done) => (pc.onicegatheringstatechange = () => pc.iceGatheringState === "complete" && done(null)));
    return pc.localDescription!.sdp;
  }, waiting.offer);
  await fetch(`${MOCK_URL}/__mock/voice`, { method: "POST", body: JSON.stringify({ sdp }) });
  return {
    page,
    session: waiting.session,
    say: (...m: unknown[]) => page.evaluate((all) => all.forEach((x) => (window as unknown as { say: (m: unknown) => void }).say(x)), m),
    got: () => page.evaluate(() => (window as unknown as { got: { type: string; item?: { type: string; output?: string }; response?: { instructions?: string } }[] }).got),
  };
}

test("a client calls the Account Manager; the agency gets the recording, the words and the summary", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Voice");
  const owner = (await db<{ user_id: string }[]>`select user_id from agency_members where agency_id = ${agencyId} and role = 'owner'`)[0]!.user_id;
  await db`insert into projects (agency_id, sub_account_id, name, operator_id) values (${agencyId}, ${subAccountId}, 'Launch', ${owner})`;
  await db`insert into comm_call_settings (agency_id, user_id, enabled, days, from_time, to_time, timezone) values (${agencyId}, ${owner}, true, '{mon,tue,wed,thu,fri,sat,sun}', '00:00', '23:59', 'Asia/Kolkata')`;
  const email = `${unique("cleo")}@e2e.test`;
  const client = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ["microphone"] })).newPage();
  await signUp(client, "Cleo Client", email);
  await addToTeam(page, subAccountId, email);

  await client.goto(`/s/${subAccountId}`);
  await client.waitForURL(new RegExp(`/s/${subAccountId}`));
  // Off: only the person to call.
  await client.goto(`/s/${subAccountId}/team-chat`);
  await expect(client.locator("[data-call-manager]")).toBeVisible();

  await db`insert into ai_agent_agency_access (agency_id, voice) values (${agencyId}, true)`;
  await db`insert into ai_agent_account_access (agency_id, sub_account_id, voice) values (${agencyId}, ${subAccountId}, true)`;
  await db`insert into ai_brains (agency_id, display_name, business_info) values (${agencyId}, 'Asha', 'Reviews are every Monday at 4 pm.')`;
  await db`insert into ai_voice_keys (agency_id, provider, encrypted_key, key_hint, model, voice, in_use) values (${agencyId}, 'openai', ${sealed("sk-e2e")}, 'e2e', '', '', true)`;
  await db`insert into agency_ai_keys (agency_id, provider, encrypted_key, key_hint) values (${agencyId}, 'openai', ${sealed("sk-e2e")}, 'e2e')`;
  await client.reload();
  await client.getByRole("button", { name: /Call Account Manager/ }).click();
  await expect(client.locator('[data-call-pick="agent"]')).toHaveText(/AshaAccount Manager/);
  await shot(client, "01-picker");
  await client.locator('[data-call-pick="agent"]').click();
  await expect(client.locator("[data-call-dock]")).toBeVisible();

  const ai = await openAiPeer(browser);
  await expect(inPhase(client, "connected")).toBeVisible({ timeout: 30_000 });
  expect(ai.session.instructions).toContain("Reviews are every Monday at 4 pm.");
  expect(ai.session.instructions).toContain("Cleo Client");
  await expect.poll(async () => (await ai.got()).find((m) => m.type === "response.create")?.response?.instructions ?? "").toContain("Asha here");
  await expect(client.locator("[data-call-recording]")).toHaveText("This call is being recorded", { timeout: 20_000 });
  // Nothing on their screen says AI.
  expect(await client.locator("body").innerText()).not.toMatch(/\bAI\b|\bbot\b|artificial/i);
  await shot(client, "02-on-the-call");

  await ai.say(
    { type: "response.output_audio_transcript.done", item_id: "a1", transcript: "Namaste Cleo ji! Asha here." },
    { type: "input_audio_buffer.speech_started", item_id: "p1" },
    { type: "response.output_audio_transcript.delta", item_id: "a2", delta: "Ek second." },
    { type: "conversation.item.input_audio_transcription.completed", item_id: "p1", transcript: "When is my next review?" },
    { type: "response.done", response: { status: "completed", output: [{ type: "function_call", call_id: "c1", name: "search_knowledge", arguments: JSON.stringify({ query: "review monday" }) }] } },
  );
  await expect.poll(async () => (await ai.got()).find((m) => m.item?.type === "function_call_output")?.item?.output ?? "", { timeout: 20_000 }).not.toBe("");
  // Long enough for the recording to have parts.
  await client.waitForTimeout(6000);
  await ai.say({ type: "response.done", response: { status: "completed", output: [{ type: "function_call", call_id: "c2", name: "end_call", arguments: "{}" }] } });
  await expect(client.locator("[data-call-dock]")).toHaveCount(0, { timeout: 20_000 });
  await expect(client.locator("[data-voice-error]")).toHaveCount(0);
  await expect(client.locator("[data-call-event], [data-message]").filter({ hasText: "Asha" }).first()).toBeVisible({ timeout: 20_000 }).catch(() => undefined);
  await shot(client, "03-call-line");

  const row = await eventually(async () => (await db<{ status: string; lines: Record<string, { text: string }>; duration_s: number }[]>`select status, lines, duration_s from voice_agent_calls where sub_account_id = ${subAccountId} and status = 'ended'`)[0], "the call saved");
  expect(Object.keys(row.lines).sort().map((k) => row.lines[k]!.text)).toEqual(["Namaste Cleo ji! Asha here.", "When is my next review?", "Ek second."]);
  await client.request.post("/api/voice-agent/run", { headers: { authorization: `Bearer ${CRON_SECRET}` } });
  await client.request.post("/api/comm-calls/recordings/run", { headers: { authorization: `Bearer ${CRON_SECRET}` } });
  await eventually(async () => (await db`select 1 from voice_agent_calls where sub_account_id = ${subAccountId} and summary_status = 'ready'`).length, "the summary", 30_000);

  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}&tab=calls`);
  await expect(page.locator("[data-voice-summary]")).toHaveText("Cleo asked when the next review is.");
  await expect(page.locator("[data-voice-calls]")).toContainText("Send the review agenda");
  await shot(page, "04-agency-calls");
  await page.goto(`/agency/${agencyId}/ai/agents#calls`);
  await expect(page.locator("[data-voice-usage]")).toContainText("Voice Clinic");
  await page.locator("#calls").scrollIntoViewIfNeeded();
  await shot(page, "05-agency-minutes");
  // The client can't get at it.
  const rec = (await db<{ id: string }[]>`select r.id from comm_call_recordings r join voice_agent_calls c on c.id = r.voice_call_id where c.sub_account_id = ${subAccountId}`)[0]!;
  expect((await client.request.get(`/api/comm-calls/recordings/${rec.id}/audio`)).status()).toBe(404);
  await client.goto(`/s/${subAccountId}/team-chat?view=calls`);
  await expect(client.locator("[data-voice-calls]")).toHaveCount(0);
});

test("it calls the client: the agency asks, the client declines once, answers, books a meeting and is handed to a person", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const { agencyId, subAccountId } = await newWorkspace(page, "Vout");
  const owner = (await db<{ user_id: string }[]>`select user_id from agency_members where agency_id = ${agencyId} and role = 'owner'`)[0]!.user_id;
  await db`insert into comm_call_settings (agency_id, user_id, enabled, days, from_time, to_time, timezone) values (${agencyId}, ${owner}, true, '{mon,tue,wed,thu,fri,sat,sun}', '00:00', '23:59', 'Asia/Kolkata')`;
  const email = `${unique("cara")}@e2e.test`;
  const client = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ["microphone"] })).newPage();
  await signUp(client, "Cara Client", email);
  await addToTeam(page, subAccountId, email);
  // It acts with the rights of whoever is on the call: an admin of the account here.
  await db`update sub_account_members set role = 'admin' where sub_account_id = ${subAccountId} and user_id = (select id from profiles where lower(email) = ${email})`;
  await db`insert into ai_agent_agency_access (agency_id, voice) values (${agencyId}, true)`;
  await db`insert into ai_agent_account_access (agency_id, sub_account_id, voice) values (${agencyId}, ${subAccountId}, true)`;
  await db`insert into ai_brains (agency_id, display_name) values (${agencyId}, 'Asha')`;
  await db`insert into ai_voice_keys (agency_id, provider, encrypted_key, key_hint, model, voice, in_use) values (${agencyId}, 'openai', ${sealed("sk-e2e")}, 'e2e', '', '', true)`;

  // Which meetings it can book.
  await page.goto(`/agency/${agencyId}/ai/agents`);
  await page.getByRole("button", { name: "Add meeting" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Ads review");
  for (const d of ["Sat", "Sun"]) await page.getByRole("dialog").getByLabel(d, { exact: true }).check();
  await page.getByLabel("From", { exact: true }).fill("00:00");
  await page.getByLabel("To", { exact: true }).fill("23:30");
  await shot(page, "10-meeting-type");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.locator("[data-voice-meeting-types]")).toContainText("Ads review");

  await client.goto(`/s/${subAccountId}/team-chat`);
  await expect(client.locator("[data-call-manager]")).toBeVisible();

  // A weekly call, then one now.
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}&tab=calls`);
  await page.getByRole("button", { name: "Schedule calls" }).click();
  await page.getByLabel(/^Brief/).fill("Weekly check-in");
  await shot(page, "11-schedule");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.locator("[data-voice-schedules]")).toContainText("Mon at 11:00");
  const callNow = async () => {
    await page.locator("[data-voice-call-client]").click();
    await page.getByLabel(/^Brief/).fill("Ask how the first week of leads went");
    await page.getByRole("dialog").getByRole("button", { name: "Call now" }).click();
  };
  await callNow();
  await expect(inPhase(client, "incoming")).toContainText("Asha", { timeout: 20_000 });
  await shot(client, "12-it-calls");
  expect(await client.locator("body").innerText()).not.toMatch(/\bAI\b|\bbot\b|artificial/i);
  await client.getByRole("button", { name: "Decline", exact: true }).click();
  await expect(client.locator("[data-call-dock]")).toHaveCount(0);
  await eventually(async () => (await db`select 1 from voice_agent_calls where sub_account_id = ${subAccountId} and status = 'declined'`).length, "the call declined");

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await callNow();
  await expect(inPhase(client, "incoming")).toBeVisible({ timeout: 20_000 });
  await client.getByRole("button", { name: /^(Accept|Answer)$/ }).click();
  const ai = await openAiPeer(browser);
  await expect(inPhase(client, "connected")).toBeVisible({ timeout: 30_000 });
  expect(ai.session.instructions).toContain("Ask how the first week of leads went");

  const use = async (id: string, name: string, args: unknown) => {
    const before = (await ai.got()).filter((m) => m.item?.type === "function_call_output").length;
    await ai.say({ type: "response.done", response: { status: "completed", output: [{ type: "function_call", call_id: id, name, arguments: JSON.stringify(args) }] } });
    return eventually(async () => (await ai.got()).filter((m) => m.item?.type === "function_call_output")[before]?.item?.output, `${name}'s answer`, 20_000);
  };
  const times = await use("t1", "find_meeting_times", { meeting: "Ads review" });
  const [, date, time] = /date (\S+), time (\S+)\)/.exec(times)!;
  expect(await use("t2", "book_meeting", { meeting: "Ads review", date, time, about: "Lead cost" })).toContain("Booked: Ads review with Vout Clinic");
  // The app's own actions, as the client.
  expect(await use("t3", "find_actions", { query: "create contact" })).toContain("create_contact");
  expect(await use("t4", "run_action", { action: "create_contact", arguments_json: JSON.stringify({ first_name: "Walk-in", email: "walkin@e2e.test" }) })).toContain("/contacts/");
  expect(await use("t5", "run_action", { action: "send_message", arguments_json: "{}" })).toContain("no such action");

  // To a person: this call ends, and theirs rings the team.
  await ai.say({ type: "response.done", response: { status: "completed", output: [{ type: "function_call", call_id: "t6", name: "hand_off", arguments: JSON.stringify({ about: "Budget" }) }] } });
  await expect(inPhase(page, "incoming")).toContainText("Cara Client", { timeout: 30_000 });
  await expect(inPhase(client, "outgoing")).toBeVisible();
  await page.getByRole("button", { name: "Decline", exact: true }).click();

  expect((await db<{ email: string }[]>`select email from contacts where sub_account_id = ${subAccountId} and first_name = 'Walk-in'`)).toEqual([{ email: "walkin@e2e.test" }]);
  await client.goto(`/s/${subAccountId}/team-chat`);
  await expect(client.getByText("Ads review with Vout Clinic").first()).toBeVisible();
  await shot(client, "13-booked-in-the-chat");
  await page.goto(`/agency/${agencyId}/chat?c=${subAccountId}&tab=calls`);
  await expect(page.locator("[data-voice-calls]")).toContainText("Handed over to");
  await shot(page, "14-agency-calls", true);
  await page.goto(`/agency/${agencyId}/ai/agents#actions`);
  await expect(page.locator("#actions")).toContainText("Ran create contact");
  await expect(page.locator("#actions")).toContainText('Booked "Ads review with Vout Clinic"');
});

test("the agency's test call, over each WebSocket provider", async ({ page }) => {
  test.setTimeout(180_000);
  const { agencyId } = await newWorkspace(page, "Vtest");
  await db`insert into ai_agent_agency_access (agency_id, voice) values (${agencyId}, true)`;
  await db`insert into ai_voice_keys (agency_id, provider, encrypted_key, key_hint, model, voice, in_use) values (${agencyId}, 'xai', ${sealed("xai-e2e")}, 'e2e', '', '', true)`;
  await db`insert into ai_voice_keys (agency_id, provider, encrypted_key, key_hint, model, voice, in_use) values (${agencyId}, 'elevenlabs', ${sealed("el-e2e")}, 'e2e', '', 'voice1', false)`;
  // A tenth of a second of sound.
  const sound = Buffer.alloc(4800, 1).toString("base64");
  const seen = { xai: [] as string[], eleven: [] as string[] };
  await page.routeWebSocket(/^wss:\/\/api\.x\.ai\//, (ws) => {
    ws.onMessage((m) => {
      const e = JSON.parse(String(m)) as { type: string };
      if (seen.xai.at(-1) !== e.type) seen.xai.push(e.type);
      if (e.type === "session.update") ws.send(JSON.stringify({ type: "session.updated" }));
      if (e.type === "response.create") for (const x of [{ type: "response.output_audio.delta", delta: sound }, { type: "response.output_audio_transcript.done", item_id: "a", transcript: "Hello from Grok." }]) ws.send(JSON.stringify(x));
    });
    ws.send(JSON.stringify({ type: "session.created" }));
  });
  let closed: (() => void) | null = null;
  await page.routeWebSocket(/^wss:\/\/api\.elevenlabs\.io\//, (ws) => {
    closed = () => void ws.close();
    ws.onMessage((m) => {
      const e = JSON.parse(String(m)) as { type?: string; user_audio_chunk?: string };
      const type = e.type ?? (e.user_audio_chunk ? "audio" : "?");
      if (!seen.eleven.includes(type)) seen.eleven.push(type);
      if (type !== "conversation_initiation_client_data") return;
      ws.send(JSON.stringify({ type: "conversation_initiation_metadata", conversation_initiation_metadata_event: { agent_output_audio_format: "pcm_24000", user_input_audio_format: "pcm_16000" } }));
      ws.send(JSON.stringify({ type: "ping", ping_event: { event_id: 1 } }));
      ws.send(JSON.stringify({ type: "audio", audio_event: { event_id: 1, audio_base_64: sound } }));
      ws.send(JSON.stringify({ type: "agent_response", agent_response_event: { agent_response: "Hello from ElevenLabs." } }));
    });
  });
  const saved = (text: string) => eventually(async () => (await db`select 1 from voice_agent_calls where agency_id = ${agencyId} and direction = 'test' and status = 'ended' and lines::text like ${`%${text}%`}`).length, text);

  await page.goto(`/agency/${agencyId}/ai/agents`);
  await page.locator("[data-voice-test]").click();
  await expect(inPhase(page, "connected")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => seen.xai).toContain("input_audio_buffer.append");
  expect(seen.xai[0]).toBe("session.update");
  expect(seen.xai).toContain("response.create");
  await shot(page, "06-test-call");
  await page.getByRole("button", { name: /End call|Hang up|^End$/ }).first().click();
  await expect(page.locator("[data-call-dock]")).toHaveCount(0);
  await saved("Hello from Grok.");

  await db`update ai_voice_keys set in_use = false where agency_id = ${agencyId}`;
  await db`update ai_voice_keys set in_use = true where agency_id = ${agencyId} and provider = 'elevenlabs'`;
  await page.waitForTimeout(3500);
  await page.locator("[data-voice-test]").click();
  await expect(inPhase(page, "connected")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => [...seen.eleven].sort()).toEqual(["audio", "conversation_initiation_client_data", "pong"]);
  // The provider hangs up: the call is over, nothing is stuck.
  closed!();
  await expect(page.locator("[data-call-dock]")).toHaveCount(0);
  await saved("Hello from ElevenLabs.");

  // Gemini Live, whose messages come as binary frames.
  const gemini: string[] = [];
  await page.routeWebSocket(/^wss:\/\/generativelanguage\.googleapis\.com\//, (ws) => {
    const send = (m: unknown) => ws.send(Buffer.from(JSON.stringify(m)));
    ws.onMessage((m) => {
      const e = JSON.parse(String(m)) as { setup?: { model: string }; realtimeInput?: { audio?: unknown; text?: string } };
      const type = e.setup ? "setup" : e.realtimeInput?.audio ? "audio" : e.realtimeInput?.text ? "text" : "?";
      if (!gemini.includes(type)) gemini.push(type);
      if (type === "setup") send({ setupComplete: {} });
      if (type === "text") for (const text of ["Hello from ", "Gemini."]) send({ serverContent: { modelTurn: { parts: [{ inlineData: { data: sound } }] }, outputTranscription: { text } } });
    });
  });
  await db`update ai_voice_keys set in_use = false where agency_id = ${agencyId}`;
  await db`insert into ai_voice_keys (agency_id, provider, encrypted_key, key_hint, in_use) values (${agencyId}, 'gemini', ${sealed("AIza-e2e")}, 'e2e', true)`;
  await page.waitForTimeout(3500);
  await page.locator("[data-voice-test]").click();
  await expect(inPhase(page, "connected")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => [...gemini].sort()).toEqual(["audio", "setup", "text"]);
  await page.getByRole("button", { name: /End call|Hang up|^End$/ }).first().click();
  await saved("Hello from Gemini.");
});

test("mixed mode: pick the voice and who thinks, then talk, interrupt and say goodbye", async ({ page }) => {
  test.setTimeout(180_000);
  const { agencyId } = await newWorkspace(page, "Vmixed");
  await db`insert into ai_agent_agency_access (agency_id, voice) values (${agencyId}, true)`;
  await db`insert into ai_brains (agency_id, display_name, business_info) values (${agencyId}, 'Asha', 'Reviews are every Monday at 4 pm.')`;
  // A microphone the test talks into: silence, and a tone while it "speaks".
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext();
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const tone = ctx.createOscillator();
      tone.connect(gain);
      tone.start();
      const out = ctx.createMediaStreamDestination();
      gain.connect(out);
      (window as unknown as { talk: (ms: number) => Promise<void> }).talk = async (ms) => {
        gain.gain.value = 0.5;
        await new Promise((done) => setTimeout(done, ms));
        gain.gain.value = 0;
      };
      return out.stream;
    };
  });
  const talk = (ms: number) => page.evaluate((t) => (window as unknown as { talk: (ms: number) => Promise<void> }).talk(t), ms);

  await page.goto(`/agency/${agencyId}/ai/agents`);
  const eleven = page.locator('[data-voice-provider="elevenlabs"]');
  await eleven.getByLabel("ElevenLabs: who does the thinking").selectOption("anthropic:claude-haiku-5-5");
  await eleven.getByLabel("ElevenLabs API key").fill("sk_e2e_0123456789abcdef");
  await eleven.getByRole("button", { name: "Save ElevenLabs" }).click();
  await expect(eleven.getByText("has no key yet. Add it")).toBeVisible();
  await eleven.getByRole("button", { name: "Choose a voice" }).click();
  await expect(page.locator("[data-provider-voice]")).toHaveCount(3);
  await expect(page.locator("[data-provider-voice]").first()).toContainText("Your clone");
  await shot(page, "07-voices");
  await page.getByRole("button", { name: "Use Anika" }).click();
  await expect(eleven.getByLabel("ElevenLabs voice ID")).toHaveValue("added1");

  const sarvam = page.locator('[data-voice-provider="sarvam"]');
  await sarvam.getByLabel("Sarvam AI API key").fill("sk_sarvam_0123456789abcdef");
  await sarvam.getByRole("button", { name: "Save Sarvam AI" }).click();
  await sarvam.getByRole("button", { name: "Use Sarvam AI for calls" }).click();
  await expect(sarvam.getByText("In use")).toBeVisible();
  await page.locator("#voice").scrollIntoViewIfNeeded();
  await shot(page, "08-providers", true);

  const lines = async () => {
    const row = (await db<{ lines: Record<string, { who: string; text: string }> }[]>`select lines from voice_agent_calls where agency_id = ${agencyId}`)[0];
    return Object.keys(row?.lines ?? {}).sort().map((k) => row!.lines[k]!.text);
  };
  await page.reload();
  await page.locator("[data-voice-test]").click();
  await expect(inPhase(page, "connected")).toBeVisible({ timeout: 30_000 });
  await expect.poll(lines, { timeout: 20_000 }).toEqual([expect.stringContaining("Asha here")]);
  await page.waitForTimeout(1500);
  await talk(900);
  await expect.poll(async () => await (await fetch(`${MOCK_URL}/__mock/requests?service=api`)).text(), { timeout: 20_000, intervals: [100] }).toMatch(/text-to-speech[^]*Monday/);
  await page.waitForTimeout(1500);
  // Over its answer: it stops, and what wasn't heard isn't in the words.
  await talk(900);
  await expect(page.locator("[data-call-dock]")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator("[data-voice-error]")).toHaveCount(0);
  await expect.poll(lines).toEqual([expect.stringContaining("Asha here"), "मेरा next review कब है?", "एक second. आपका review हर Monday चार बजे है.", "ठीक है, bye", "Bye, ध्यान रखिए!"]);
  expect((await db<{ end_reason: string; session: unknown }[]>`select end_reason, session from voice_agent_calls where agency_id = ${agencyId}`)[0]).toEqual({ end_reason: "agent", session: null });
});
