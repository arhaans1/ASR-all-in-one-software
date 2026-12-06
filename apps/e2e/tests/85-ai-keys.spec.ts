import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("AI settings: save a provider's key, change its model without pasting the key again, remove it; a connection link is named when revoked", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "AiKeys");
  await page.goto(`/s/${subAccountId}/pages/ai-settings`);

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
