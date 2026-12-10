import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, signUp, unique } from "./helpers";

// Sheet comments (docs/SHEETS.md "Comments"): a comment on a cell with a mention, a view-only teammate reads it and
// replies (the grid stays read-only for them), the owner sees the reply without reloading, the comment moves with its
// cell when a row is inserted above, and resolving it is saved.
type Row = { id: string; parent_id: string | null; tab_id: string | null; cell: string | null; body: string; resolved_at: Date | null };
const comments = (sheetId: string) => db<Row[]>`select id, parent_id, tab_id, cell, body, resolved_at from sheet_comments where sheet_id = ${sheetId} order by created_at`;
const grid = (p: Page) => p.getByTestId("sheet-grid").locator('canvas[id^="univer-sheet-main-canvas"]');
// Default sizes at 100%: the row header is ~46 px wide, the column header ~20 px high, columns 88 px, rows 24 px.
const at = (col: number, row: number) => ({ x: 46 + 88 * col + 40, y: 20 + 24 * row + 12 });

test("Sheet comments: mention, a view-only teammate replies, live update, moves with its cell, resolve", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { subAccountId: sub } = await newWorkspace(page, "Sheetnotes");

  // A teammate who can only view docs and sheets.
  const email = `${unique("meera")}@e2e.test`;
  await page.goto(`/s/${sub}/team`);
  await page.getByRole("button", { name: "Invite" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByRole("button", { name: "Create invite link" }).click();
  const linkIn = async () => (await dialog.locator("input[readonly]").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).find((t) => /\/invite\/[\w-]{20,}/.test(t)) ?? null;
  await expect.poll(linkIn).not.toBeNull();
  const mateCtx = await browser.newContext();
  const mate = await mateCtx.newPage();
  await signUp(mate, "Meera Shah", email);
  await mate.goto(new URL((await linkIn())!).pathname);
  await mate.getByRole("button", { name: "Accept invitation" }).click();
  await mate.waitForURL(new RegExp(`/s/${sub}`));
  const [m] = await db<{ id: string; user_id: string }[]>`select m.id, m.user_id from memberships m join profiles p on p.id = m.user_id where p.email = ${email} and m.sub_account_id = ${sub}`;
  await db`update sub_account_members set modules = array_append(modules, 'docs') where sub_account_id = ${sub} and user_id = ${m!.user_id}`;
  await db`insert into membership_overrides (membership_id, permission_key, effect) values (${m!.id}, 'docs.edit', 'deny') on conflict (membership_id, permission_key) do update set effect = 'deny'`;

  // The owner makes a sheet and comments on B2, mentioning Meera.
  await page.goto(`/s/${sub}/sheets`);
  await page.getByRole("button", { name: "New sheet" }).first().click();
  await page.waitForURL(new RegExp(`/s/${sub}/sheets/[0-9a-f-]{36}$`));
  const sheetId = page.url().split("/").pop()!;
  await expect(grid(page)).toBeVisible({ timeout: 30_000 });
  await grid(page).click({ position: at(0, 0) });
  for (const row of [["Plan", "Price"], ["Basic", "699"]]) {
    await page.keyboard.type(row[0]!);
    await page.keyboard.press("Tab");
    await page.keyboard.type(row[1]!);
    await page.keyboard.press("Enter");
  }
  await expect(page.getByTestId("sheet-saved")).toBeVisible({ timeout: 20_000 });
  await grid(page).click({ position: at(1, 1), button: "right" });
  await page.getByRole("button", { name: "Add Comment", exact: true }).first().click();
  await page.keyboard.type("Is 699 right, @Meera Shah");
  await page.getByRole("button", { name: "Add Comment", exact: true }).last().click();
  await expect.poll(async () => (await comments(sheetId)).map((c) => [c.cell, c.body])).toEqual([["B2", "Is 699 right, @Meera Shah"]]);
  const threadId = (await comments(sheetId))[0]!.id;
  const [alert] = await db<{ kind: string; link: string }[]>`select kind, link from team_notifications where user_id = ${m!.user_id}`;
  expect(alert).toEqual({ kind: "doc_mention", link: `/s/${sub}/sheets/${sheetId}?comment=${threadId}#comment-${threadId}` });
  // A comment isn't an edit of the sheet.
  const revision = (await db<{ revision: number }[]>`select revision from sheets where id = ${sheetId}`)[0]!.revision;

  // Meera opens it: read-only grid, but she can read the thread and reply.
  await mate.goto(`/s/${sub}/sheets/${sheetId}`);
  await expect(grid(mate)).toBeVisible({ timeout: 30_000 });
  await grid(mate).click({ position: at(1, 1) });
  await expect(mate.getByText("Is 699 right, @Meera Shah", { exact: true })).toBeVisible();
  await mate.getByText("Reply or add others with @").click({ force: true });
  await mate.keyboard.type("Yes, launch price");
  await mate.getByRole("button", { name: "Comment", exact: true }).click();
  await expect.poll(async () => (await comments(sheetId)).map((c) => [c.parent_id, c.body])).toEqual([
    [null, "Is 699 right, @Meera Shah"],
    [threadId, "Yes, launch price"],
  ]);
  await grid(mate).click({ position: at(0, 3) });
  await mate.keyboard.type("Nope");
  await mate.keyboard.press("Enter");
  await mateCtx.close();

  // The owner gets the reply without reloading (once they've paused), then inserts a row above: the comment moves to B3.
  // (The editor checks every 10 s and reloads comments once you've left the grid alone for 5 s; a click counts.)
  await expect(async () => {
    await page.waitForTimeout(16_000);
    await grid(page).click({ position: at(1, 1) });
    await expect(page.getByText("Yes, launch price", { exact: true })).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 60_000 });
  expect((await db<{ revision: number }[]>`select revision from sheets where id = ${sheetId}`)[0]!.revision).toBe(revision);
  await grid(page).click({ position: { x: 20, y: at(0, 0).y }, button: "right" });
  await page.getByRole("button").filter({ hasText: "rows above" }).click({ position: { x: 12, y: 12 } });
  await expect.poll(async () => (await comments(sheetId))[0]!.cell, { timeout: 20_000 }).toBe("B3");

  // Resolving is saved; the marker leaves the cell.
  await grid(page).click({ position: at(1, 2) });
  await page.getByRole("button", { name: "Mark as resolved" }).click();
  await expect.poll(async () => (await comments(sheetId))[0]!.resolved_at).not.toBeNull();
});
