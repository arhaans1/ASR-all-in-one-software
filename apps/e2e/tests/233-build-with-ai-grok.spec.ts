import { expect, test } from "@playwright/test";
import { db, newWorkspace, sentTo } from "./helpers";

// docs/AI-BUILDER.md: Build with AI on a Grok (xAI) key. Grok speaks OpenAI's chat API at api.x.ai (servers/mocks.ts
// answers it with the same script as OpenAI): the build goes to xAI with the account's model, makes the page, and the
// usage is counted against xAI.
test("Build with AI on Grok: the build goes to xAI and makes the page", async ({ page }) => {
  test.setTimeout(180_000);
  const { subAccountId } = await newWorkspace(page, "BuildGrok");

  await page.goto(`/s/${subAccountId}/settings/ai`);
  await expect(page.getByLabel("Grok (xAI) model")).toHaveValue("grok-4");
  await page.getByLabel("Grok (xAI) API key").fill(`xai-e2e-${"g".repeat(24)}GROK`);
  await page.getByRole("button", { name: "Save Grok (xAI) key" }).click();
  await expect(page.getByText("Grok (xAI) key saved.")).toBeVisible();

  await page.goto(`/s/${subAccountId}/build`);
  await page.getByLabel("What should we build?").fill("A page for my free morning yoga trial class in Bandra, with a sign-up form.");
  await page.getByRole("button", { name: "Start building" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/build/[0-9a-f-]{36}$`));
  const chat = page.getByRole("region", { name: "Chat" });
  await expect(chat.getByText("Done. Have a look at the preview.")).toBeVisible({ timeout: 60_000 });
  await expect(page.frameLocator('iframe[title^="Preview"]').getByRole("heading", { name: "Morning yoga in Bandra" })).toBeVisible({ timeout: 30_000 });

  // The requests went to xAI (none to OpenAI for this account), with Grok's model and the build's tools.
  const ours = (r: { body: Record<string, unknown> }) => JSON.stringify(r.body).includes(subAccountId);
  const calls = (await sentTo("xai")).filter((r) => r.path === "/v1/chat/completions" && ours(r));
  expect(calls).toHaveLength(2);
  expect(calls.every((c) => c.body.model === "grok-4")).toBe(true);
  expect(((calls[0]!.body.tools as { function: { name: string } }[]) ?? []).map((t) => t.function.name)).toContain("create_website_page");
  expect((await sentTo("openai")).filter(ours)).toEqual([]);

  const [built] = await db<{ id: string }[]>`select id from pages where sub_account_id = ${subAccountId} and slug = 'sunrise-yoga'`;
  expect(built, "the build made the page").toBeTruthy();
  await expect
    .poll(async () => (await db<{ metadata: Record<string, string> }[]>`select metadata from usage_events where sub_account_id = ${subAccountId} and meter = 'ai_requests'`).map((u) => [u.metadata.provider, u.metadata.model]))
    .toEqual([["xai", "grok-4"]]);
});
