import { expect, test } from "@playwright/test";
import { db, newWorkspace, sentTo } from "./helpers";

// docs/AI-BUILDER.md "The builder screen": when the AI provider fails, the error stays on the build (also after a
// reload) with "Try again", which goes on from the saved message: no second copy of it, and the build finishes.
test("Build with AI: a provider error, then Try again", async ({ page }) => {
  test.setTimeout(180_000);
  const { subAccountId } = await newWorkspace(page, "BuildRetry");

  await page.goto(`/s/${subAccountId}/settings/ai`);
  await page.getByLabel("ChatGPT (OpenAI) API key").fill(`sk-proj-e2e-${"r".repeat(24)}TRYA`);
  await page.getByRole("button", { name: "Save ChatGPT (OpenAI) key" }).click();
  await expect(page.getByText("ChatGPT (OpenAI) key saved.")).toBeVisible();

  // servers/mocks.ts answers the first two requests for this message with 503 (the SDK retries once).
  await page.goto(`/s/${subAccountId}/build`);
  await page.getByLabel("What should we build?").fill("A page for my yoga trial class (provider busy).");
  await page.getByRole("button", { name: "Start building" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/build/[0-9a-f-]{36}$`));
  const sessionId = page.url().split("/").at(-1)!;
  const chat = page.getByRole("region", { name: "Chat" });
  const problem = "ChatGPT (OpenAI) is having trouble right now. Try again in a minute.";
  await expect(chat.getByText(problem)).toBeVisible({ timeout: 60_000 });
  await expect(chat.getByRole("button", { name: "Try again" })).toBeVisible();

  const [failed] = await db<{ status: string; last_error: string | null }[]>`select status, last_error from ai_build_sessions where id = ${sessionId}`;
  expect(failed).toEqual({ status: "error", last_error: problem });
  const before = await db<{ role: string }[]>`select role from ai_build_messages where session_id = ${sessionId} order by seq`;
  expect(before.map((m) => m.role)).toEqual(["user"]);
  // This build's requests: the context note sent with the message names the account.
  const ours = async () => (await sentTo("openai")).filter((r) => r.path === "/v1/chat/completions" && JSON.stringify(r.body).includes(subAccountId));
  expect(await ours()).toHaveLength(2);

  // The error and the button are still there after a reload; Try again finishes the build from the saved message.
  await page.reload();
  await expect(chat.getByText(problem)).toBeVisible();
  await chat.getByRole("button", { name: "Try again" }).click();
  await expect(chat.getByText("Done. Have a look at the preview.")).toBeVisible({ timeout: 60_000 });
  await expect(chat.getByText(problem)).toHaveCount(0);
  await expect(chat.getByRole("button", { name: "Try again" })).toHaveCount(0);

  // The answer shows while it streams; the run saves it and frees the build right after.
  await expect.poll(async () => (await db<{ status: string; last_error: string | null; version: number }[]>`select status, last_error, version from ai_build_sessions where id = ${sessionId}`)[0]).toEqual({ status: "idle", last_error: null, version: 1 });
  const after = await db<{ role: string; content: { text?: string } }[]>`select role, content from ai_build_messages where session_id = ${sessionId} order by seq`;
  expect(after.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
  expect(after[0]!.content.text).toBe("A page for my yoga trial class (provider busy).");
  const [built] = await db<{ id: string }[]>`select id from pages where sub_account_id = ${subAccountId} and slug = 'sunrise-yoga'`;
  expect(built, "the build made the page after trying again").toBeTruthy();
  await expect(page.frameLocator('iframe[title^="Preview"]').getByRole("heading", { name: "Morning yoga in Bandra" })).toBeVisible({ timeout: 30_000 });
});
