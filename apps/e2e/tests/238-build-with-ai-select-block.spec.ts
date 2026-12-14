import { expect, test } from "@playwright/test";
import { docx, para, run } from "../../../packages/core/test/docx-fixture";
import { db, eventually, newWorkspace, sentTo } from "./helpers";

// docs/AI-BUILDER.md "The builder screen" → Select: on a builder (drag-and-drop) page, Select in Build with AI picks the
// block clicked in the preview and sends its node id with the next message, so the AI changes only that block
// (servers/mocks.ts: update_node on the selection's node_id). A Word brief attached with Doc goes in as its text, and Compare shows the block before and after.
type Node = { id: string; type: string; props: Record<string, unknown>; children?: Node[] };

test("Build with AI: Select picks a block on a builder page and the AI changes only that block", async ({ page }) => {
  test.setTimeout(180_000);
  const { subAccountId } = await newWorkspace(page, "BuildSelectBlock");

  await page.goto(`/s/${subAccountId}/settings/ai`);
  await page.getByLabel("ChatGPT (OpenAI) API key").fill(`sk-proj-e2e-${"c".repeat(24)}SEL1`);
  await page.getByRole("button", { name: "Save ChatGPT (OpenAI) key" }).click();
  await expect(page.getByText("ChatGPT (OpenAI) key saved.")).toBeVisible();

  // A builder page with a headline and a text block.
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Welcome page");
  await dialog.getByLabel("Web address").fill("welcome-page");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const heading: Node = { id: "t1", type: "heading", props: { text: "Welcome in", level: 2 } };
  const intro: Node = { id: "t2", type: "paragraph", props: { html: "<p>We teach calm, clear skincare.</p>" } };
  const root: Node[] = [{ id: "s1", type: "section", props: {}, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [heading, intro] }] }] }];
  await db`update pages set content = content || ${db.json({ version: 2, root, sections: [] } as never)}::jsonb where id = ${pageId}`;

  // Edit with AI on that page; the first message names no block, so the AI asks which one.
  await page.goto(`/s/${subAccountId}/build?page=${pageId}`);
  await page.getByLabel("What should change?").fill("Make this heading friendlier.");
  await page.getByRole("button", { name: "Start editing" }).click();
  await page.waitForURL(/\/build\/[0-9a-f-]{36}/);
  await expect(page.getByText("Which block should I change?")).toBeVisible({ timeout: 60_000 });

  // Select, then click the headline in the preview: the chip shows it.
  const preview = page.frameLocator('iframe[title="Preview: Welcome page"]');
  await expect(preview.getByRole("heading", { name: "Welcome in" })).toBeVisible();
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await preview.getByRole("heading", { name: "Welcome in" }).click();
  await expect(preview.getByText("We teach calm, clear skincare.")).toBeVisible();
  // Named where it sits, as the Layers panel names it (rows and columns left out).
  await expect(page.getByRole("region", { name: "Chat" }).getByText('Welcome page › Section › Headline "Welcome in"')).toBeVisible();

  // A Word document as the brief: its text goes with the message.
  const brief = await docx({ body: para(run("Tone: warm and plain, for first-time visitors.")) });
  await page.getByLabel("Attach a document").setInputFiles({ name: "Brief.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: brief });
  await expect(page.getByRole("region", { name: "Chat" }).getByText("Brief.docx")).toBeVisible();

  await page.getByLabel("Message", { exact: true }).fill("Make this heading friendlier.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Done. The heading is friendlier now.")).toBeVisible({ timeout: 60_000 });

  // Only the headline changed, and the preview shows it.
  await eventually(async () => {
    const [row] = await db<{ content: { root?: Node[] } }[]>`select content from pages where id = ${pageId}`;
    const col = row!.content.root?.[0]?.children?.[0]?.children?.[0]?.children ?? [];
    return col[0]?.props.text === "Come on in, friend" && col[1]?.props.html === "<p>We teach calm, clear skincare.</p>";
  }, "the AI changed only the headline");
  await expect(preview.getByRole("heading", { name: "Come on in, friend" })).toBeVisible({ timeout: 20_000 });
  // Compare with previous shows the page before and after that message, rendered as visitors would see it.
  await page.getByRole("button", { name: "Compare with previous" }).click();
  const compare = page.getByRole("dialog");
  await expect(compare.frameLocator('iframe[title="before"]').getByRole("heading", { name: "Welcome in" })).toBeVisible();
  await expect(compare.frameLocator('iframe[title="after"]').getByRole("heading", { name: "Come on in, friend" })).toBeVisible();
  await page.keyboard.press("Escape");

  // The message carried the block's node id.
  const [sent] = await db<
    { content: { text: string; selection?: { nodeId?: string } } }[]
  >`select content from ai_build_messages where sub_account_id = ${subAccountId} and role = 'user' and content->'selection' is not null`;
  expect(sent!.content.selection?.nodeId).toBe("t1");
  expect(sent!.content.text).toContain('[Attached document "Brief.docx"]\nTone: warm and plain, for first-time visitors.');

  // A new page made with ready sections in this builder build is stored as a page tree right away, and the AI is
  // offered only block-by-block edits (update_node), not whole-page rewrites (docs/AI-BUILDER.md "Builder blocks").
  await page.getByLabel("Message", { exact: true }).fill("Add a thank-you page.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Done. The thank-you page is ready.")).toBeVisible({ timeout: 60_000 });
  const [made] = await db<{ content: { version?: number; root?: Node[] } }[]>`select content from pages where sub_account_id = ${subAccountId} and title = 'Thank you'`;
  expect(made!.content.version).toBe(2);
  expect(JSON.stringify(made!.content.root)).toContain("Thank you for joining");
  const offered = (await sentTo("openai"))
    .filter((r) => r.path === "/v1/chat/completions" && JSON.stringify(r.body).includes(subAccountId))
    .flatMap((r) => ((r.body.tools ?? []) as { function?: { name?: string } }[]).map((t) => t.function?.name));
  expect(offered).toContain("update_node");
  expect(offered).not.toContain("update_page");
  expect(offered).not.toContain("update_section");

  // The page's look (brand colour, fonts) changes with set_page_look, kept in the history: Undo puts it back.
  const brand = async () => (await db<{ c: string | null }[]>`select content->'theme'->>'primaryColor' as c from pages where id = ${pageId}`)[0]!.c;
  const before = await brand();
  await page.getByLabel("Message", { exact: true }).fill("Make the page green.");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Done. The page is green now.")).toBeVisible({ timeout: 60_000 });
  expect(await brand()).toBe("#16a34a");
  await expect(page.getByRole("region", { name: "Chat" }).getByText("Changed the page's look")).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("region", { name: "Chat" }).getByRole("button", { name: "Undo this change" }).last().click();
  await expect(page.getByText(/^Restored /)).toBeVisible();
  await expect.poll(brand).toBe(before);
});
