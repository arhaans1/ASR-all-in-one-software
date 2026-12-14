import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace } from "./helpers";

// docs/AI-BUILDER.md "In the page editor": "Ask AI" on a block in the drag-and-drop builder opens the AI panel's chat
// with that block picked; the message goes to the page's Build with AI chat (servers/mocks.ts: update_node on the
// block's node_id), the builder shows the changed draft without a reload, "Undo this change" puts it back, and the panel shows the
// chat so far when the page is opened again.
type Node = { id: string; type: string; props: Record<string, unknown>; children?: Node[] };

test("page builder: Ask AI on a block changes it from the AI panel's chat, and Undo puts it back", async ({ page }) => {
  test.setTimeout(180_000);
  const { subAccountId } = await newWorkspace(page, "BuilderAiChat");

  await page.goto(`/s/${subAccountId}/settings/ai`);
  await page.getByLabel("ChatGPT (OpenAI) API key").fill(`sk-proj-e2e-${"b".repeat(24)}BLD1`);
  await page.getByRole("button", { name: "Save ChatGPT (OpenAI) key" }).click();
  await expect(page.getByText("ChatGPT (OpenAI) key saved.")).toBeVisible();

  // A builder page with one headline.
  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("button", { name: "New page" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Start blank" }).click();
  await dialog.getByLabel("Page name").fill("Welcome page");
  await dialog.getByLabel("Web address").fill("welcome-page");
  await dialog.getByRole("button", { name: "Create page" }).click();
  await page.waitForURL(/pages\/[0-9a-f-]{36}/);
  const pageId = /pages\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const root: Node[] = [
    { id: "s1", type: "section", props: {}, children: [{ id: "r1", type: "row", props: {}, children: [{ id: "c1", type: "column", props: {}, children: [{ id: "t1", type: "heading", props: { text: "Welcome in", level: 2 } }] }] }] },
  ];
  await db`update pages set content = content || ${db.json({ version: 2, root, sections: [] } as never)}::jsonb where id = ${pageId}`;

  await page.goto(`/s/${subAccountId}/pages/${pageId}?builder=new`);
  const canvas = page.frameLocator('iframe[title="Page canvas"]');
  await expect(canvas.getByRole("heading", { name: "Welcome in" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  // Pick the headline, then "Ask AI" in its toolbar: the AI panel opens with the chat and the block picked.
  await canvas.getByRole("heading", { name: "Welcome in" }).click();
  await canvas.getByRole("toolbar").getByRole("button", { name: "Ask AI" }).click();
  const chat = page.getByRole("region", { name: "AI chat" });
  await expect(chat).toBeVisible();
  await expect(chat.getByText("Selected block")).toBeVisible();
  await chat.getByLabel("Ask AI to change this page").fill("Make this heading friendlier.");
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(chat.getByText("Done. The heading is friendlier now.")).toBeVisible({ timeout: 60_000 });

  // The draft changed, and the builder shows it without a reload.
  await eventually(async () => {
    const [row] = await db<{ content: { root?: Node[] } }[]>`select content from pages where id = ${pageId}`;
    return row!.content.root?.[0]?.children?.[0]?.children?.[0]?.children?.[0]?.props.text === "Come on in, friend";
  }, "the AI changed the headline");
  await expect(canvas.getByRole("heading", { name: "Come on in, friend" })).toBeVisible({ timeout: 20_000 });

  // The chat is the page's own Build with AI chat: it links there, and the session is about this page.
  const [session] = await db<{ id: string; target_kind: string; target_id: string; mode: string }[]>`select id, target_kind, target_id, mode from ai_build_sessions where sub_account_id = ${subAccountId}`;
  expect(session).toMatchObject({ target_kind: "page", target_id: pageId, mode: "blocks" });
  await expect(page.getByRole("link", { name: "Open in Build with AI" })).toHaveAttribute("href", `/s/${subAccountId}/build/${session!.id}`);
  // Nothing went live.
  expect((await db<{ published_at: Date | null }[]>`select published_at from pages where id = ${pageId}`)[0]!.published_at).toBeNull();

  // "Undo this change" (after a confirm) puts the page back to before that message, and the builder shows it.
  page.once("dialog", (d) => void d.accept());
  await chat.getByRole("button", { name: "Undo this change" }).click();
  await expect(chat.getByText("Undone.")).toBeVisible();
  await eventually(async () => {
    const [row] = await db<{ content: { root?: Node[] } }[]>`select content from pages where id = ${pageId}`;
    return row!.content.root?.[0]?.children?.[0]?.children?.[0]?.children?.[0]?.props.text === "Welcome in";
  }, "the headline is back");
  await expect(canvas.getByRole("heading", { name: "Welcome in" })).toBeVisible({ timeout: 20_000 });

  // Opened again later, the AI panel shows the page's chat so far, and the next message goes on with the same chat.
  await page.reload();
  await page.getByRole("navigation", { name: "Builder panels" }).getByRole("button", { name: "AI" }).click();
  await expect(chat.getByText("Make this heading friendlier.")).toBeVisible();
  await expect(chat.getByText("Done. The heading is friendlier now.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open in Build with AI" })).toHaveAttribute("href", `/s/${subAccountId}/build/${session!.id}`);
});
