import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { addToTeam, cleanUpPlatformAdmin, db, eventually, newWorkspace, signUp, unique } from "./helpers";

// The AI agents' switches, training and voice keys (docs/AI-BRAIN.md). Screenshots go to test-results/ai-agents/.
const SHOTS = join(process.cwd(), "test-results", "ai-agents");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
test.use({ viewport: { width: 1440, height: 900 } });
const wide = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test("a super admin turns the agents on, the agency trains the Account Manager, the client account its Assistant", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const { email, agencyId, subAccountId } = await newWorkspace(page, "Brain");
  const [me] = await db<{ id: string }[]>`select id from profiles where email = ${email.toLowerCase()}`;

  // Off for everyone at first: no Assistant tab, and the accounts can't be picked.
  await page.goto(`/s/${subAccountId}/settings/ai`);
  await expect(page.getByRole("link", { name: "Assistant", exact: true })).toHaveCount(0);
  await page.goto(`/agency/${agencyId}/ai/agents`);
  await expect(page.getByText("This isn't turned on for your agency").first()).toBeVisible();
  await expect(page.getByRole("switch", { name: "Account Manager for Brain Clinic" })).toBeDisabled();

  await db`insert into platform_admins (user_id, role) values (${me!.id}, 'admin')`;
  try {
    await page.goto("/admin");
    await page.getByRole("button", { name: /^AI agents for Brain Agency/ }).first().click();
    const dialog = page.getByRole("dialog");
    for (const product of ["Voice Account Manager", "Assistant"]) await dialog.getByRole("checkbox", { name: new RegExp(`^${product}`) }).check();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("row").filter({ has: page.getByRole("button", { name: /^AI agents for Brain Agency/ }) }).first().getByText("Voice, Assistant")).toBeVisible();
    // The screen only: with every agency listed, the whole page is too tall for one picture.
    await page.screenshot({ path: join(SHOTS, "admin.png") });
  } finally {
    await cleanUpPlatformAdmin(me!.id);
  }

  await page.goto(`/agency/${agencyId}/ai`);
  await page.getByRole("link", { name: "AI agents" }).click();
  for (const product of ["voice", "assistant"]) {
    const card = page.locator(`#accounts-${product}`);
    await card.getByRole("switch", { name: /for Brain Clinic/ }).check();
    await card.getByRole("button", { name: "Save" }).click();
    await eventually(async () => (await db`select 1 from ai_agent_account_access where sub_account_id = ${subAccountId} and ${product === "voice" ? db`voice` : db`assistant`}`).length, `${product} on`);
  }

  // On, but no provider yet: clients don't see it, and the agency is told why.
  await page.reload();
  await expect(page.locator("[data-voice-not-ready]")).toContainText("The Account Manager is on for Brain Clinic, but clients can't see or call it yet: no voice provider is connected.");
  await shot(page, "agency-not-ready");
  await page.goto(`/s/${subAccountId}/settings/assistant`);
  await expect(page.locator("[data-voice-not-ready]")).toBeVisible();
  await page.goto(`/agency/${agencyId}/ai/agents`);

  // The voice key is sealed; only its end shows.
  const openai = page.locator('[data-voice-provider="openai"]');
  await expect(openai.locator('[data-voice-terms="openai"]')).toBeVisible();
  await openai.getByLabel("API key").fill("sk-e2e-0123456789abcdefWXYZ");
  await openai.getByRole("button", { name: "Save OpenAI" }).click();
  await expect(openai.getByText("In use")).toBeVisible();
  await expect(openai.getByText("…WXYZ")).toBeVisible();

  await page.reload();
  await expect(page.locator("[data-voice-not-ready]")).toHaveCount(0);

  // xAI Grok Voice runs on the xAI key already in AI settings: ticked by itself, nothing to paste. Another key can still be pasted.
  const xai = page.locator('[data-voice-provider="xai"]');
  await expect(xai.getByRole("checkbox")).toHaveCount(0);
  await db`insert into agency_ai_keys (agency_id, provider, encrypted_key, key_hint) values (${agencyId}, 'xai', 'v1.saved', 'KEY9')`;
  await page.reload();
  await expect(xai.getByRole("checkbox", { name: "Use your saved xAI key (…KEY9)" })).toBeChecked();
  await expect(xai.getByLabel("API key")).toHaveCount(0);
  await xai.getByRole("checkbox").uncheck();
  await expect(xai.getByLabel("API key")).toBeVisible();
  await xai.getByRole("checkbox").check();
  await xai.getByRole("button", { name: "Save xAI" }).click();
  await expect(xai.getByText("Uses your saved key ending …KEY9")).toBeVisible();
  await xai.scrollIntoViewIfNeeded();
  await xai.screenshot({ path: join(SHOTS, "xai-saved.png") });
  await eventually(async () => (await db`select 1 from ai_voice_keys where agency_id = ${agencyId} and provider = 'xai' and saved_key and encrypted_key = 'v1.saved'`).length, "the saved key for voice");

  const persona = page.locator("#persona");
  await persona.getByLabel("Display name").fill("Asha");
  await persona.getByLabel("Language").selectOption("hindi");
  await persona.getByRole("button", { name: "Save" }).click();
  await eventually(async () => (await db`select 1 from ai_brains where agency_id = ${agencyId} and sub_account_id is null and display_name = 'Asha' and language = 'hindi'`).length, "the name");
  await expect(page.locator("#faqs")).toContainText("No questions yet");
  await expect(page.locator("#faqs").getByLabel("Question 1", { exact: true })).toHaveCount(0);
  await page.locator("#faqs").getByRole("button", { name: "Add question" }).click();
  await page.locator("#faqs").getByLabel("Question 1", { exact: true }).fill("When is my review?");
  await page.locator("#faqs").getByLabel("Answer 1", { exact: true }).fill("Every Monday.");
  await page.locator("#faqs").getByRole("button", { name: "Save questions" }).click();
  await eventually(async () => (await db`select 1 from ai_brains where agency_id = ${agencyId} and sub_account_id is null and jsonb_array_length(faqs) = 1 and display_name = 'Asha'`).length, "the question");
  const docs = page.locator("#documents");
  await docs.getByRole("button", { name: "Paste text" }).click();
  await docs.getByLabel("Title").fill("Price list");
  await docs.getByLabel("Text", { exact: true }).fill("Meta ads management is 25,000 a month.");
  await docs.getByRole("button", { name: "Add", exact: true }).click();
  await expect(docs.getByText("Price list")).toBeVisible();
  await page.reload();
  await expect(persona.getByLabel("Display name")).toHaveValue("Asha");
  await shot(page, "agency");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await wide(page)).toBe(true);
  // A long hint goes under its label on a phone, not squeezed beside it.
  const [name, hint] = await Promise.all([0, 1].map((n) => page.locator('#training label[for="brain-culture"] > span').nth(n).boundingBox()));
  expect(hint!.y).toBeGreaterThanOrEqual(name!.y + name!.height - 1);
  await shot(page, "agency-phone");

  // The client account's own.
  await page.goto(`/s/${subAccountId}/profile`);
  await page.getByRole("link", { name: "Assistant", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/assistant/);
  await expect(page.getByText("No AI is connected yet")).toBeVisible();
  await page.locator("#training").getByLabel("Offers", { exact: false }).fill("Teeth cleaning at 999");
  await page.locator("#training").getByRole("button", { name: "Save training" }).click();
  await eventually(async () => (await db`select 1 from ai_brains where sub_account_id = ${subAccountId} and offers = 'Teeth cleaning at 999'`).length, "the offers");
  await expect(page.locator("#voice")).toContainText("Only your agency's team sees this, never the client");
  await expect(page.locator('[data-voice-terms="openai"]')).toHaveText("What callers are told is the agency's Call notice, in the agency's own settings.");
  expect(await wide(page)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, "account");

  // The client's own admin trains the Assistant, and reads nothing about how the Account Manager's calls are made.
  const email2 = `${unique("cara")}@e2e.test`;
  const client = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await signUp(client, "Cara Client", email2);
  await addToTeam(page, subAccountId, email2);
  await db`update sub_account_members set role = 'admin' where sub_account_id = ${subAccountId} and user_id = (select id from profiles where lower(email) = ${email2})`;
  await client.goto(`/s/${subAccountId}/settings/assistant`);
  await expect(client.locator("#training")).toBeVisible();
  await expect(client.locator("#voice")).toHaveCount(0);
  await expect(client.locator("main")).not.toContainText(/voice provider|Sarvam|ElevenLabs|Gemini|OpenAI|Grok/i);
  await shot(client, "account-client");
  // With only the Account Manager on, there's nothing for them to set.
  await db`update ai_agent_account_access set assistant = false where sub_account_id = ${subAccountId}`;
  await client.goto(`/s/${subAccountId}/profile`);
  await expect(client.getByRole("link", { name: "Brand", exact: true })).toBeVisible();
  await expect(client.getByRole("link", { name: "Assistant", exact: true })).toHaveCount(0);
});
