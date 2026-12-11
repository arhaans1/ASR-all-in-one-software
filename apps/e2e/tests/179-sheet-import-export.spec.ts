import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Sheets import and export (docs/SHEETS.md "Import and export"): a CSV file becomes a sheet (formulas calculated), a
// wrong file is refused, and the sheet downloads as Excel and as CSV from the editor's Download menu.
test("Sheet import and export: CSV in, Excel and CSV out", async ({ page }) => {
  test.setTimeout(120_000);
  const { subAccountId: sub } = await newWorkspace(page, "Sheetio");
  await page.goto(`/s/${sub}/media`);

  await page.getByRole("button", { name: "New file" }).click();
  await page.getByRole("menuitem", { name: "Import a spreadsheet…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Excel or CSV file (.xlsx, .csv)").setInputFiles({ name: "old.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3, 4]) });
  await dialog.getByRole("button", { name: "Import" }).click();
  await expect(dialog.getByText(/old Excel file \(\.xls\)/)).toBeVisible();

  const csv = "Plan,Price,Pin\nBasic,699,007\nPro,1999,560001\nTotal,=SUM(B2:B3),\n";
  await dialog.getByLabel("Excel or CSV file (.xlsx, .csv)").setInputFiles({ name: "Price list.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await dialog.getByRole("button", { name: "Import" }).click();
  await page.waitForURL(new RegExp(`/s/${sub}/sheets/[0-9a-f-]{36}$`));
  const sheetId = page.url().split("/").pop()!;
  await expect(page.getByTestId("sheet-saved")).toBeVisible({ timeout: 30_000 });
  const [row] = await db<{ title: string; source: string; data: { sheetOrder: string[]; sheets: Record<string, { cellData: Record<string, Record<string, { v?: unknown; f?: string }>> }> } }[]>`
    select title, source, data from sheets where id = ${sheetId}`;
  expect(row).toMatchObject({ title: "Price list", source: "csv" });
  const cells = row!.data.sheets[row!.data.sheetOrder[0]!]!.cellData;
  expect(cells[3]![1]).toMatchObject({ f: "=SUM(B2:B3)", v: 2698 });
  expect(cells[1]![2]).toMatchObject({ v: "007" });

  await page.getByRole("button", { name: "Download" }).click();
  const [xlsx] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "Excel (.xlsx)" }).click()]);
  expect(xlsx.suggestedFilename()).toBe("Price list.xlsx");
  expect(Buffer.concat(await (await xlsx.createReadStream()).toArray()).subarray(0, 2).toString()).toBe("PK");

  await page.getByRole("button", { name: "Download" }).click();
  const [out] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "CSV (this tab)" }).click()]);
  expect(out.suggestedFilename()).toBe("Price list.csv");
  expect(Buffer.concat(await (await out.createReadStream()).toArray()).toString("utf8")).toBe("﻿Plan,Price,Pin\r\nBasic,699,007\r\nPro,1999,560001\r\nTotal,2698,\r\n");
  expect((await page.request.get(`/s/${sub}/sheets/${sheetId}/export?format=exe`)).status()).toBe(404);
});
