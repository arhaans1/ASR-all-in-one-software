import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { cleanUpPlatformAdmin, db, eventually, newWorkspace } from "./helpers";

// The AI agents' switches, training and voice keys (docs/AI-BRAIN.md). Screenshots go to test-results/ai-agents/.
const SHOTS = join(process.cwd(), "test-results", "ai-agents");
mkdirSync(SHOTS, { recursive: true });
const shot = (p: Page, name: string) => p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
test.use({ viewport: { width: 1440, height: 900 } });
const wide = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test("a super admin turns the agents on, the agency trains the Account Manager, the client account its Assistant", async ({ page }) => {
  test.setTimeout(180_000);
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

  // The voice key is sealed; only its end shows.
  const openai = page.locator('[data-voice-provider="openai"]');
  await expect(openai.locator('[data-voice-terms="openai"]')).toBeVisible();
  await openai.getByLabel("API key").fill("sk-e2e-0123456789abcdefWXYZ");
  await openai.getByRole("button", { name: "Save OpenAI" }).click();
  await expect(openai.getByText("In use")).toBeVisible();
  await expect(openai.getByText("…WXYZ")).toBeVisible();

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
  await expect(page.locator("#voice")).toContainText("Calls use your agency's voice AI");
  await expect(page.locator('[data-voice-terms="openai"]')).toContainText("Your agency writes what callers are told");
  expect(await wide(page)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, "account");
});
