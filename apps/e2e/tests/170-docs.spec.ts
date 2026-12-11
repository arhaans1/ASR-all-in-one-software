import { createHash, randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { db, newLibraryFile, newWorkspace } from "./helpers";

// Docs (docs/DOCS.md): write a doc in the editor (formatting, checklist, autosave), paste rich text the way Google Docs
// puts it on the clipboard, push a doc in over MCP and read it back as Markdown, version history and restore, the bin.
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

async function connect(page: Page, request: APIRequestContext) {
  const { client_id } = await (await request.post("/api/oauth/register", { data: { client_name: "Claude", redirect_uris: [REDIRECT] } })).json();
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest().toString("base64url");
  let hit: URL | null = null;
  await page.route(`${REDIRECT}**`, (route) => ((hit = new URL(route.request().url())), route.fulfill({ status: 200, body: "ok" })));
  await page.goto(`/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s", resource: "http://localhost/api/mcp" })}`);
  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => hit?.searchParams.get("code") ?? "").not.toBe("");
  const res = await request.post("/api/oauth/token", { form: { grant_type: "authorization_code", code: hit!.searchParams.get("code")!, redirect_uri: REDIRECT, client_id, code_verifier: verifier } });
  const { access_token } = await res.json();
  let id = 0;
  return async <T = Record<string, unknown>>(name: string, args: Record<string, unknown>): Promise<T> => {
    const r = await request.post("/api/mcp", {
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", authorization: `Bearer ${access_token}` },
      data: { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } },
    });
    const text = await r.text();
    const body = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))!.slice(6));
    const result = body.result as { content: { text: string }[]; isError?: boolean };
    if (result.isError) throw new Error(`${name}: ${result.content[0]!.text}`);
    return JSON.parse(result.content[0]!.text) as T;
  };
}

const stored = async (docId: string) => (await db<{ title: string; html: string; revision: number }[]>`select title, html, revision from docs where id = ${docId}`)[0]!;

/** Pastes HTML into the focused editor the way a browser does for a copy from Google Docs. */
async function pasteHtml(page: Page, html: string, text: string) {
  await page.evaluate(
    ([h, t]) => {
      const data = new DataTransfer();
      data.setData("text/html", h!);
      data.setData("text/plain", t!);
      document.querySelector(".ProseMirror")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    },
    [html, text],
  );
}

test("Docs: write with formatting and autosave, paste from Google Docs, history and restore, bin", async ({ page }) => {
  const { subAccountId: sub } = await newWorkspace(page, "Docs");
  // Docs and sheets live in the Library: no Docs item in the left menu, and the old list redirects there.
  await expect(page.getByRole("navigation").getByRole("link", { name: "Docs", exact: true })).toHaveCount(0);
  await page.goto(`/s/${sub}/docs?q=plan`);
  await expect(page).toHaveURL(new RegExp(`/s/${sub}/media\\?q=plan$`));
  const docId = await newLibraryFile(page, sub, "Document");

  await page.getByLabel("Title").fill("Launch plan");
  const body = page.locator(".ProseMirror");
  await body.click();
  await page.getByLabel("Text style").selectOption("2");
  await page.keyboard.type("Goals");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Sell the ");
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.type("₹699 course");
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Checklist" }).click();
  await page.keyboard.type("Record videos");
  await expect(page.getByTestId("doc-saved")).toBeVisible();
  await expect.poll(async () => (await stored(docId)).html).toBe('<h2>Goals</h2><p>Sell the <strong>₹699 course</strong></p><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Record videos</p></li></ul>');
  expect((await stored(docId)).title).toBe("Launch plan");

  // Ticking the checklist item saves too; a reload shows everything as it was.
  await page.locator('.ProseMirror ul[data-type="taskList"] input[type="checkbox"]').check();
  await expect.poll(async () => (await stored(docId)).html).toContain('data-checked="true"');
  await page.reload();
  await expect(page.getByLabel("Title")).toHaveValue("Launch plan");
  await expect(body.locator("h2")).toHaveText("Goals");
  await expect(body.locator("strong")).toHaveText("₹699 course");
  await expect(page.getByText(/Edited by Docs Owner/)).toBeVisible();

  // Rich text from Google Docs: its wrapper <b style="font-weight:normal"> isn't bold; styled spans, headings, lists and tables are kept.
  await body.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await pasteHtml(
    page,
    `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234"><h3 dir="ltr"><span style="font-size:13pt;">Pricing</span></h3><p dir="ltr"><span style="font-weight:700;">Bold from Docs</span><span> and </span><span style="font-style:italic;">italic</span></p><ul><li dir="ltr"><p dir="ltr"><span>First point</span></p></li></ul><div dir="ltr"><table><tbody><tr><td><p><span>Plan</span></p></td><td><p><span>Price</span></p></td></tr><tr><td><p><span>Basic</span></p></td><td><p><span>₹699</span></p></td></tr></tbody></table></div></b>`,
    "Pricing\nBold from Docs and italic\nFirst point\nPlan Price\nBasic ₹699",
  );
  await expect(body.locator("h3")).toHaveText("Pricing");
  await expect(page.getByTestId("doc-saved")).toBeVisible();
  await expect.poll(async () => (await stored(docId)).html).toContain("<strong>Bold from Docs</strong> and <em>italic</em>");
  const html = (await stored(docId)).html;
  expect(html).toContain("<h3>Pricing</h3>");
  expect(html).toContain("<li><p>First point</p></li>");
  expect(html).toMatch(/<table[^>]*>.*<td[^>]*><p>Basic<\/p><\/td><td[^>]*><p>₹699<\/p><\/td>/);
  expect(html).not.toContain("docs-internal-guid");

  // Version history: name the current version, change the doc, restore the named one.
  await page.getByRole("link", { name: "Version history" }).click();
  await page.getByLabel("Version name").fill("Before cuts");
  await page.getByRole("button", { name: "Save named version" }).click();
  await expect(page.getByRole("link", { name: /Before cuts/ })).toBeVisible();
  await page.getByRole("link", { name: "Back to the doc" }).click();
  await page.getByLabel("Title").fill("Launch plan (short)");
  await expect.poll(async () => (await stored(docId)).title).toBe("Launch plan (short)");
  await page.getByRole("link", { name: "Version history" }).click();
  await page.getByRole("link", { name: /Before cuts/ }).click();
  await page.getByRole("button", { name: "Restore this version" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Restore" }).click();
  await page.waitForURL(new RegExp(`/docs/${docId}$`));
  await expect(page.getByLabel("Title")).toHaveValue("Launch plan");

  // The bin: move it there (the Library's Archived; the old bin address redirects there), restore it.
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await page.waitForURL(new RegExp(`/s/${sub}/media`));
  await page.goto(`/s/${sub}/docs?bin=1`);
  await expect(page).toHaveURL(new RegExp(`/s/${sub}/media\\?archived=1$`));
  await page.getByRole("button", { name: "Actions for Launch plan" }).click();
  await page.getByRole("menuitem", { name: "Restore" }).click();
  await expect(page.getByText("Doc restored")).toBeVisible();
  await expect(page.getByText("Nothing archived")).toBeVisible();

  // Library search finds it by its text, in any folder.
  await page.getByRole("searchbox", { name: "Search the Library" }).fill("Record videos");
  await expect(page).toHaveURL(new RegExp(`/s/${sub}/media\\?q=Record`));
  await expect(page.getByRole("region", { name: "Search results" }).getByRole("link", { name: "Launch plan", exact: true })).toBeVisible();
});

test("Docs over MCP: landing page copy pushed in as an editable doc, edited in the app, read back as Markdown", async ({ page, request }) => {
  const { subAccountId: sub } = await newWorkspace(page, "Docsmcp");
  const mcp = await connect(page, request);
  const md = "# Calm Kids course\n\nHelp your child **sleep better** in 7 days.\n\n## What you get\n\n- 12 short videos\n\n- [ ] Bonus workbook\n\n| Plan | Price |\n| --- | --- |\n| Course | ₹699 |";
  const made = await mcp<{ id: string; url: string; created: boolean }>("create_doc", { sub_account_id: sub, content: md });
  expect(made.created).toBe(true);
  expect(made.url).toContain(`/s/${sub}/docs/${made.id}`);

  await page.goto(`/s/${sub}/docs/${made.id}`);
  await expect(page.getByLabel("Title")).toHaveValue("Calm Kids course");
  const body = page.locator(".ProseMirror");
  await expect(body.locator("table td").last()).toHaveText("₹699");
  await body.locator("h2").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" today");
  await expect(page.getByTestId("doc-saved")).toBeVisible();
  await expect.poll(async () => (await stored(made.id)).html).toContain("<h2>What you get today</h2>");

  const read = await mcp<{ content: string; revision: number; updatedBy: string }>("get_doc", { sub_account_id: sub, doc_id: made.id });
  expect(read.content).toBe(md.replace("## What you get", "## What you get today"));
  expect(read.updatedBy).toBe("Docsmcp Owner");
  await mcp("update_doc", { sub_account_id: sub, doc_id: made.id, content: "## Guarantee\n\n7-day refund.", mode: "append", base_revision: read.revision });
  await page.reload();
  await expect(page.locator(".ProseMirror h2").last()).toHaveText("Guarantee");
  expect((await mcp<{ docs: { id: string }[] }>("list_docs", { sub_account_id: sub })).docs.map((d) => d.id)).toEqual([made.id]);
});
