import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("Settings → AI: the agency's key is used until the account adds its own; save a key, change its model without pasting it again, remove it; a connection link is named when revoked", async ({ page }) => {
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
  await expect(inUse).toContainText("Your agency's key");
  await expect(inUse).toContainText("key ending …AGCY");
  await expect(page.getByRole("heading", { name: "Your agency's keys" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/pages`);
  await expect(page.getByText(/Using your AI connection: ChatGPT \(OpenAI\) \(your agency's key\)/)).toBeVisible();
  await page.goto(`/s/${subAccountId}/settings/ai`);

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
  await expect(inUse).toContainText("Your agency's key");

  // An MCP connection link: shown once, then revoked by name.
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
