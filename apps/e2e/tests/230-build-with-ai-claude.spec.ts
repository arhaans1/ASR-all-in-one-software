import { expect, test } from "@playwright/test";
import { db, newWorkspace, sentTo } from "./helpers";

type Block = { type: string; [k: string]: unknown };
type Sent = { model: string; system: unknown; tools: { name: string; input_schema: { properties?: Record<string, unknown> } }[]; messages: { role: string; content: string | Block[] }[]; [k: string]: unknown };

// docs/AI-BUILDER.md: a build on the account's own Claude key (scripted by servers/mocks.ts, which answers with a thinking
// block first, as Claude's newer models do). Claude refuses a conversation whose earlier part changed, so every request
// must repeat the previous one exactly, with each answer's blocks (thinking and its signature included) unchanged.
test("Build with AI on Claude: the request and an append-only history with thinking blocks", async ({ page }) => {
  test.setTimeout(180_000);
  const { subAccountId } = await newWorkspace(page, "BuildClaude");

  await page.goto(`/s/${subAccountId}/settings/ai`);
  await expect(page.getByLabel("Claude (Anthropic) model")).toHaveValue("claude-opus-5-5");
  await page.getByLabel("Claude (Anthropic) API key").fill(`sk-ant-e2e-${"c".repeat(24)}CLDE`);
  await page.getByRole("button", { name: "Save Claude (Anthropic) key" }).click();
  await expect(page.getByText("Claude (Anthropic) key saved.")).toBeVisible();

  const before = (await sentTo("anthropic")).length;
  await page.goto(`/s/${subAccountId}/build`);
  await page.getByLabel("What should we build?").fill("A page for my free morning yoga trial class in Bandra, with a sign-up form.");
  await page.getByRole("button", { name: "Start building" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/build/[0-9a-f-]{36}$`));
  const chat = page.getByRole("region", { name: "Chat" });
  await expect(chat.getByText("Done. Have a look at the preview.")).toBeVisible({ timeout: 60_000 });
  await expect(page.frameLocator('iframe[title^="Preview"]').getByRole("heading", { name: "Morning yoga in Bandra" })).toBeVisible({ timeout: 30_000 });

  await chat.getByLabel("Message").fill("Change the headline to say evening instead.");
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(chat.getByText("Done. Have a look at the preview.")).toHaveCount(2, { timeout: 60_000 });
  const [built] = await db<{ content: { html: string } }[]>`select content from pages where sub_account_id = ${subAccountId} and slug = 'sunrise-yoga'`;
  expect(built!.content.html).toContain("Evening yoga in Bandra");

  const sent = (await sentTo("anthropic")).slice(before).filter((r) => r.path.startsWith("/v1/messages")).map((r) => r.body as unknown as Sent);
  expect(sent).toHaveLength(4);

  // The request: the key's model, medium effort, cached prefix, the build's tools without an account to choose,
  // nothing Claude's newer models refuse.
  const first = sent[0]!;
  expect(first.model).toBe("claude-opus-5-5");
  expect(first.output_config).toEqual({ effort: "medium" });
  expect(first.cache_control).toEqual({ type: "ephemeral" });
  expect(first.fallbacks).toBe("default");
  for (const k of ["temperature", "top_p", "top_k", "thinking", "tool_choice"]) expect(first).not.toHaveProperty(k);
  const save = first.tools.find((t) => t.name === "create_website_page")!;
  expect(save.input_schema.properties).toHaveProperty("html");
  expect(save.input_schema.properties).not.toHaveProperty("sub_account_id");

  // Append-only: each request starts with the whole previous request, the same system prompt and tools.
  for (let i = 1; i < sent.length; i++) {
    expect(sent[i]!.system).toEqual(first.system);
    expect(sent[i]!.tools).toEqual(first.tools);
    expect(sent[i]!.messages.slice(0, sent[i - 1]!.messages.length)).toEqual(sent[i - 1]!.messages);
  }
  // Each answer went back as it came: thinking (with its signature) first, then the text and the tool call.
  const answers = sent.slice(1).map((s, i) => s.messages[sent[i]!.messages.length]!);
  answers.forEach((a, i) => {
    expect(a.role).toBe("assistant");
    expect((a.content as Block[])[0]).toEqual({ type: "thinking", thinking: "", signature: `sig-e2e-${sent[i]!.messages.length}` });
  });
  expect((answers[0]!.content as Block[]).map((b) => b.type)).toEqual(["thinking", "text", "tool_use"]);
  // Each tool result answers its call.
  const call = (answers[0]!.content as Block[]).find((b) => b.type === "tool_use")!;
  const result = (sent[1]!.messages.at(-1)!.content as Block[])[0]!;
  expect(result).toMatchObject({ type: "tool_result", tool_use_id: call.id });

  // Usage counts Claude's cached and uncached input.
  const usage = await db<{ metadata: Record<string, string> }[]>`select metadata from usage_events where sub_account_id = ${subAccountId} and meter = 'ai_requests'`;
  expect(usage.length).toBeGreaterThanOrEqual(2);
  expect(usage.every((u) => u.metadata.provider === "anthropic" && u.metadata.model === "claude-opus-5-5")).toBe(true);
});
