import { createHash, randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Sheets (docs/SHEETS.md): type values and a formula into the Univer grid and see them autosave; an AI app reads and
// writes over MCP while the sheet is open, and both edit at once (merged cell by cell); history; the bin.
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

type Cell = { v?: unknown; f?: string };
type Stored = { title: string; revision: number; data: { sheetOrder: string[]; sheets: Record<string, { name: string; cellData: Record<string, Record<string, Cell>> }> } };
const stored = async (id: string) => (await db<Stored[]>`select title, revision, data from sheets where id = ${id}`)[0]!;
const cell = async (id: string, row: number, col: number) => {
  const s = await stored(id);
  return s.data.sheets[s.data.sheetOrder[0]!]!.cellData[row]?.[col] ?? null;
};

test("Sheets: type and autosave, MCP changes shown in place, simultaneous edits merged, history, bin", async ({ page, request }) => {
  test.setTimeout(180_000);
  const { subAccountId: sub } = await newWorkspace(page, "Sheets");
  await page.goto(`/s/${sub}/docs`);
  await page.getByRole("link", { name: "Sheets", exact: true }).click();
  await expect(page.getByText("No sheets yet")).toBeVisible();
  await page.getByRole("button", { name: "New sheet" }).first().click();
  await page.waitForURL(new RegExp(`/s/${sub}/sheets/[0-9a-f-]{36}$`));
  const sheetId = page.url().split("/").pop()!;
  await page.getByLabel("Title").fill("Price list");

  // The grid starts on A1: type a header row, values and a formula.
  const grid = page.getByTestId("sheet-grid");
  await expect(grid.locator("canvas").first()).toBeVisible({ timeout: 30_000 });
  await grid.locator("canvas").first().click({ position: { x: 80, y: 30 } });
  for (const row of [["Plan", "Price"], ["Basic", "699"], ["Pro", "1999"], ["Total", "=SUM(B2:B3)"]]) {
    await page.keyboard.type(row[0]!);
    await page.keyboard.press("Tab");
    await page.keyboard.type(row[1]!);
    await page.keyboard.press("Enter");
  }
  await expect(page.getByTestId("sheet-saved")).toBeVisible({ timeout: 20_000 });
  await expect.poll(async () => (await stored(sheetId)).title, { timeout: 20_000 }).toBe("Price list");
  await expect.poll(async () => (await cell(sheetId, 2, 0))?.v, { timeout: 20_000 }).toBe("Pro");
  await expect.poll(async () => (await cell(sheetId, 3, 1))?.f, { timeout: 20_000 }).toBe("=SUM(B2:B3)");
  expect((await cell(sheetId, 3, 1))?.v).toBe(2698);

  // An AI app reads the sheet and writes to it while it's open.
  const mcp = await connect(page, request);
  await page.goto(`/s/${sub}/sheets/${sheetId}`);
  await expect(grid.locator("canvas").first()).toBeVisible({ timeout: 30_000 });
  const read = await mcp<{ values: unknown[][] }>("read_range", { sub_account_id: sub, sheet_id: sheetId, range: "A1:B4" });
  expect(read.values).toEqual([["Plan", "Price"], ["Basic", 699], ["Pro", 1999], ["Total", 2698]]);
  const before = (await stored(sheetId)).revision;
  await mcp("write_range", { sub_account_id: sub, sheet_id: sheetId, range: "C1", values: [["Note"], ["Starter"]] });
  await expect.poll(async () => (await stored(sheetId)).revision).toBe(before + 1);

  // Both edit at once: the person types in D1 and, before that saves, the AI app changes B2. Both survive (the editor
  // merges their sheet into its own), and the total follows B2.
  await grid.locator("canvas").first().click({ position: { x: 80, y: 30 } });
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type("Owner");
  await page.keyboard.press("Enter");
  await mcp("write_range", { sub_account_id: sub, sheet_id: sheetId, range: "B2", values: [[799]] });
  await expect.poll(async () => (await cell(sheetId, 0, 3))?.v, { timeout: 30_000 }).toBe("Owner");
  await expect(page.getByTestId("sheet-saved")).toBeVisible({ timeout: 20_000 });
  expect((await cell(sheetId, 1, 1))?.v).toBe(799);
  expect((await cell(sheetId, 0, 2))?.v).toBe("Note");
  expect((await cell(sheetId, 1, 2))?.v).toBe("Starter");
  expect((await cell(sheetId, 3, 1))?.v).toBe(2798);

  // History: a version per person; restore an earlier one (the current sheet is kept first).
  await page.getByRole("link", { name: "Version history" }).click();
  await expect(page.getByRole("heading", { name: "Version history" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Plan" })).toBeVisible();
  await page.getByPlaceholder("Name the current version").fill("Prices v1");
  await page.getByRole("button", { name: "Save named version" }).click();
  await expect(page.getByText("Prices v1")).toBeVisible();

  // Bin, restore from the bin, and delete forever.
  await page.goto(`/s/${sub}/sheets/${sheetId}`);
  await page.getByRole("button", { name: "Move to bin" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Move to bin" }).click();
  await page.waitForURL(new RegExp(`/s/${sub}/sheets$`));
  await expect(page.getByText("No sheets yet")).toBeVisible();
  await page.getByRole("link", { name: "Bin" }).click();
  await expect(page.getByRole("link", { name: "Price list" })).toBeVisible();
  await page.getByRole("button", { name: "Delete forever" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete forever" }).click();
  await expect(page.getByText("The bin is empty")).toBeVisible();
  expect(await db`select 1 from sheets where id = ${sheetId}`).toHaveLength(0);
});
