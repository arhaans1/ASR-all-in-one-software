import { expect, test } from "@playwright/test";
import { db, newWorkspace, sentTo } from "./helpers";

// docs/AI-BUILDER.md: a build with the account's own AI key (OpenAI here, scripted by servers/mocks.ts) makes a custom
// HTML page with a form from its HTML, shows it in the preview, changes only what a re-prompt asks for, keeps a version
// per message and undoes a change.
test("Build with AI: page with a form, a targeted edit, versions and undo", async ({ page }) => {
  test.setTimeout(180_000);
  const { subAccountId } = await newWorkspace(page, "BuildAi");

  await page.goto(`/s/${subAccountId}/settings/ai`);
  await page.getByLabel("ChatGPT (OpenAI) API key").fill(`sk-proj-e2e-${"b".repeat(24)}BILD`);
  await page.getByRole("button", { name: "Save ChatGPT (OpenAI) key" }).click();
  await expect(page.getByText("ChatGPT (OpenAI) key saved.")).toBeVisible();

  await page.goto(`/s/${subAccountId}/build`);
  await page.getByLabel("What should we build?").fill("A page for my free morning yoga trial class in Bandra, with a sign-up form.");
  await page.getByRole("button", { name: "Start building" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/build/[0-9a-f-]{36}$`));
  const sessionId = page.url().split("/").at(-1)!;
  const chat = page.getByRole("region", { name: "Chat" });
  await expect(chat.getByText("Done. Have a look at the preview.")).toBeVisible({ timeout: 60_000 });
  // The reply streams before the turn is saved: its Undo button shows once the version is (the session is idle again).
  await expect(chat.getByRole("button", { name: "Undo this change" })).toHaveCount(1, { timeout: 30_000 });

  // The page, its form (made from the HTML's inputs) and the build's first version.
  const [built] = await db<
    { id: string; content: { html: string }; published_at: Date | null }[]
  >`select id, content, published_at from pages where sub_account_id = ${subAccountId} and slug = 'sunrise-yoga'`;
  expect(built, "the build made the page").toBeTruthy();
  expect(built!.published_at).toBeNull();
  const forms = await db<{ id: string; name: string; fields: { key?: string; kind: string }[] }[]>`select id, name, fields from forms where sub_account_id = ${subAccountId}`;
  expect(forms.map((f) => f.name)).toEqual(["Yoga trial"]);
  expect(built!.content.html).toContain(`data-asr-form="${forms[0]!.id}"`);
  const [session] = await db<
    { target_kind: string; target_id: string; version: number; status: string }[]
  >`select target_kind, target_id, version, status from ai_build_sessions where id = ${sessionId}`;
  expect(session).toMatchObject({ target_kind: "page", target_id: built!.id, version: 1, status: "idle" });

  // The preview shows the draft.
  const preview = page.frameLocator('iframe[title^="Preview"]');
  await expect(preview.getByRole("heading", { name: "Morning yoga in Bandra" })).toBeVisible({ timeout: 30_000 });

  // What the AI was given: the build's tools, never ones that delete or send, and no account to choose.
  // Only this account's requests: other Build with AI tests talk to the same stand-in at the same time.
  const ours = async () => (await sentTo("openai")).filter((r) => r.path === "/v1/chat/completions" && JSON.stringify(r.body).includes(subAccountId));
  const calls = await ours();
  expect(calls.length).toBeGreaterThanOrEqual(2);
  const tools = (calls[0]!.body.tools as { function: { name: string; parameters: { properties?: Record<string, unknown> } } }[]).map((t) => t.function);
  const names = tools.map((t) => t.name);
  expect(names).toEqual(expect.arrayContaining(["create_website_page", "get_page_html", "edit_page_html", "get_custom_page_guide"]));
  expect(names.filter((n) => /^(delete|send)_/.test(n))).toEqual([]);
  // Tool groups the message didn't ask for wait for load_tools (the message asked for a form, so the form tools are in).
  expect(names).toEqual(expect.arrayContaining(["create_form", "load_tools"]));
  expect(names).not.toContain("create_calendar");
  expect(names).not.toContain("create_product");
  expect(tools.find((t) => t.name === "create_website_page")!.parameters.properties).not.toHaveProperty("sub_account_id");

  // Select: click the headline in the preview; it goes with the next message, which changes only it (edit_page_html);
  // the form is the same one.
  await chat.getByRole("button", { name: "Select" }).click();
  await preview.getByRole("heading", { name: "Morning yoga in Bandra" }).click();
  await expect(chat.getByText('h1 "Morning yoga in Bandra"')).toBeVisible();
  await chat.getByLabel("Message").fill("Change the headline to say evening instead.");
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(chat.getByText("Done. Have a look at the preview.")).toHaveCount(2, { timeout: 60_000 });
  await expect(chat.getByRole("button", { name: "Undo this change" })).toHaveCount(2, { timeout: 30_000 });
  await expect(preview.getByRole("heading", { name: "Evening yoga in Bandra" })).toBeVisible({ timeout: 30_000 });
  // The new version loaded hidden over the old one and replaced it (no blank reload): one preview frame is left.
  await expect(page.locator('iframe[title^="Loading"]')).toHaveCount(0);
  await expect(page.locator('iframe[title^="Preview"]')).toHaveCount(1);
  const html = async () => (await db<{ content: { html: string } }[]>`select content from pages where id = ${built!.id}`)[0]!.content.html;
  const edited = await html();
  expect(edited).toContain("Evening yoga in Bandra");
  expect(edited).toContain(`data-asr-form="${forms[0]!.id}"`);
  expect((await db`select id from forms where sub_account_id = ${subAccountId}`).length).toBe(1);
  await expect.poll(async () => (await db<{ version: number }[]>`select version from ai_build_sessions where id = ${sessionId}`)[0]!.version).toBe(2);
  // The AI got the selected element with the message.
  const asked = (await ours()).map((r) => r.body.messages as { role: string; content: unknown }[]);
  const lastAsk = asked
    .at(-1)!
    .filter((m) => m.role === "user")
    .at(-1)!;
  expect(String(lastAsk.content)).toContain("[The person selected one element in the preview");
  expect(String(lastAsk.content)).toContain("<h1>Morning yoga in Bandra</h1>");
  await expect(chat.getByText('h1 "Morning yoga in Bandra"')).toHaveCount(1);

  // Compare with previous: the page before and after the message, side by side.
  await chat.getByRole("button", { name: "Compare with previous" }).last().click();
  const compare = page.getByRole("dialog", { name: "Sunrise Yoga: v1 → v2" });
  await expect(compare.frameLocator('iframe[title="before"]').getByRole("heading", { name: "Morning yoga in Bandra" })).toBeVisible();
  await expect(compare.frameLocator('iframe[title="after"]').getByRole("heading", { name: "Evening yoga in Bandra" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(compare).toBeHidden();

  // Each request was counted against the plan, with the account's own provider.
  const usage = await db<{ meter: string; metadata: Record<string, string> }[]>`select meter, metadata from usage_events where sub_account_id = ${subAccountId} and meter = 'ai_requests'`;
  expect(usage.length).toBeGreaterThanOrEqual(2);
  expect(usage.every((u) => u.metadata.feature === "ai_build" && u.metadata.provider === "openai")).toBe(true);

  // Undo the last change: the headline goes back, through the page's own history.
  page.once("dialog", (d) => d.accept());
  await chat.getByRole("button", { name: "Undo this change" }).last().click();
  await expect(page.getByText(/^Restored /)).toBeVisible();
  await expect.poll(html).toContain("Morning yoga in Bandra");
  await expect(preview.getByRole("heading", { name: "Morning yoga in Bandra" })).toBeVisible({ timeout: 30_000 });

  // Undo the first message (before the build): what the build made is listed to keep or delete. The form someone
  // already filled in starts unticked with its submissions; deleting the rest removes only the page.
  const [ws] = await db<{ agency_id: string }[]>`select agency_id from sub_accounts where id = ${subAccountId}`;
  await db`insert into form_submissions (agency_id, sub_account_id, form_id, answers) values (${ws!.agency_id}, ${subAccountId}, ${forms[0]!.id}, '[]')`;
  page.once("dialog", (d) => d.accept());
  await chat.getByRole("button", { name: "Undo this change" }).first().click();
  const made = page.getByRole("dialog", { name: "Made by this build" });
  await expect(made.getByRole("checkbox", { name: 'Page "Sunrise Yoga"' })).toBeChecked();
  await expect(made.getByRole("checkbox", { name: /Form "Yoga trial"/ })).not.toBeChecked();
  await expect(made.getByText("1 submission")).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await made.getByRole("button", { name: "Delete selected (1)" }).click();
  await expect(page.getByText('Deleted Page "Sunrise Yoga".')).toBeVisible();
  await expect(made).toBeHidden();
  expect(await db`select id from pages where id = ${built!.id}`).toHaveLength(0);
  expect(await db`select id from forms where id = ${forms[0]!.id}`).toHaveLength(1);
});
