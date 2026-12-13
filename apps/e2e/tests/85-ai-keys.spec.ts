import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("Settings → AI: the agency's AI is used until the account adds its own (without showing its key), the agency can turn it off per account; save a key, change its model without pasting it again, remove it; a connection link is named when revoked", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "AiKeys");
  // The old address (Pages → AI settings) leads here; so does the sidebar.
  await page.goto(`/s/${subAccountId}/pages/ai-settings`);
  await expect(page).toHaveURL(new RegExp(`/s/${subAccountId}/settings/ai$`));
  await expect(page.getByRole("heading", { name: "AI", exact: true })).toBeVisible();
  await expect(page.getByText("No AI connected yet.")).toBeVisible();
  await expect(page.getByRole("link", { name: "AI", exact: true })).toHaveAttribute("href", `/s/${subAccountId}/settings/ai`);

  // The agency adds a key once (and picks its model); the client account uses it.
  await page.goto(`/agency/${agencyId}/ai`);
  const openai = page.getByRole("listitem").filter({ has: page.getByLabel("OpenAI key", { exact: true }) });
  await openai.getByLabel("OpenAI key", { exact: true }).fill(`sk-agency-e2e-${"a".repeat(20)}AGCY`);
  await openai.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Key saved.")).toBeVisible();
  await expect(openai.getByLabel("OpenAI model for client accounts")).toHaveValue("gpt-5");
  await page.goto(`/s/${subAccountId}/settings/ai`);
  const inUse = page.locator('[data-ai="in-use"]');
  await expect(inUse).toContainText("Your agency's AI");
  // The client account never sees the agency's key details.
  await expect(page.getByText("AGCY")).toHaveCount(0);
  await page.goto(`/s/${subAccountId}/pages`);
  await expect(page.getByText("Using your AI connection: your agency's AI.")).toBeVisible();

  // The agency turns its AI off for this client account, then on again.
  await page.goto(`/agency/${agencyId}/ai`);
  const access = page.locator('[data-ai="client-access"]');
  await access.getByLabel("AiKeys Clinic uses your AI keys").uncheck();
  await expect(page.getByText("AiKeys Clinic no longer uses your AI keys.")).toBeVisible();
  await expect.poll(async () => (await db<{ agency_ai: boolean }[]>`select agency_ai from sub_accounts where id = ${subAccountId}`)[0]?.agency_ai).toBe(false);
  await page.goto(`/s/${subAccountId}/settings/ai`);
  await expect(page.getByText("No AI connected yet.")).toBeVisible();
  await expect(page.locator('[data-ai="agency"]')).toContainText("Your agency's AI: not included.");
  await page.goto(`/agency/${agencyId}/ai`);
  await access.getByLabel("AiKeys Clinic uses your AI keys").check();
  await expect(page.getByText("AiKeys Clinic now uses your AI keys.")).toBeVisible();
  await page.goto(`/s/${subAccountId}/settings/ai`);
  await expect(inUse).toContainText("Your agency's AI");

  // Each card's fields and buttons say which provider they're for.
  await expect(page.getByLabel("Claude (Anthropic) model")).toHaveValue("claude-opus-5-5");
  await page.getByLabel("ChatGPT (OpenAI) API key").fill("too-short");
  await page.getByRole("button", { name: "Save ChatGPT (OpenAI) key" }).click();
  await expect(page.getByText("That doesn't look like an API key")).toBeVisible();

  await page.getByLabel("Claude (Anthropic) model").selectOption("claude-sonnet-5-5");
  await page.getByLabel("Claude (Anthropic) API key").fill(`sk-ant-e2e-${"k".repeat(24)}WXYZ`);
  await page.getByRole("button", { name: "Save Claude (Anthropic) key" }).click();
  await expect(page.getByText("Claude (Anthropic) key saved.")).toBeVisible();
  const claude = page.locator("div.rounded-xl, div.rounded-2xl").filter({ has: page.getByLabel("Claude (Anthropic) model") }).last();
  await expect(claude).toContainText("Connected");
  await expect(claude).toContainText("key ending …WXYZ");
  // The account's own key now takes over.
  await expect(inUse).toContainText("Your own key");
  await expect(inUse).toContainText("Claude (Anthropic)");
  const saved = async () => (await db<{ model: string; key_hint: string; encrypted_key: string }[]>`select model, key_hint, encrypted_key from ai_credentials where sub_account_id = ${subAccountId} and provider = 'anthropic'`)[0];
  const first = (await saved())!;
  expect(first).toMatchObject({ model: "claude-sonnet-5-5", key_hint: "WXYZ" });
  expect(first.encrypted_key).not.toContain("sk-ant-e2e");

  // The model changes on its own; the key stays.
  await expect(page.getByLabel("Claude (Anthropic) replacement key")).not.toHaveAttribute("required", "");
  await page.getByLabel("Claude (Anthropic) model").selectOption("claude-haiku-5-5");
  await page.getByRole("button", { name: "Save Claude (Anthropic)", exact: true }).click();
  await expect(page.getByText("Claude (Anthropic) model saved.")).toBeVisible();
  await expect.poll(async () => (await saved())?.model).toBe("claude-haiku-5-5");
  expect((await saved())!.encrypted_key).toBe(first.encrypted_key);

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Remove Claude (Anthropic) key" }).click();
  await expect(page.getByText("Claude (Anthropic) key removed.")).toBeVisible();
  await expect.poll(saved).toBeUndefined();
  await expect(page.getByLabel("Claude (Anthropic) API key")).toHaveAttribute("required", "");
  await expect(inUse).toContainText("Your agency's AI");

  // An MCP connection link: shown once, then revoked by name.
  // Connection links sit under Advanced (signing in from the app is the main way).
  await page.getByText("Advanced: connection links").click();
  await page.getByRole("button", { name: "New connection" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Priya's Claude");
  await dialog.getByRole("button", { name: "Create link" }).click();
  await expect(dialog.getByText("Connection link created. Copy it now: it won't be shown again.", { exact: false })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.reload();
  await page.getByRole("button", { name: "Revoke Priya's Claude" }).click();
  await expect(page.getByText("Priya's Claude revoked.")).toBeVisible();
  await expect.poll(async () => (await db`select revoked_at from api_tokens where sub_account_id = ${subAccountId}`)[0]?.revoked_at ?? null).not.toBeNull();
});
