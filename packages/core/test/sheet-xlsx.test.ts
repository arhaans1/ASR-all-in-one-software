import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { readSheetRange, writeSheetRange, formatSheetRange, setSheetLayout } from "../src/sheet-engine";
import { findTab, newWorkbook } from "../src/sheet-format";
import { csvToWorkbook, googleSheetExportUrl, importSheetFile, parseCsv, sheetFileKind, sheetFileName, sheetTitleFromFileName, workbookToCsv, workbookToXlsx, xlsxToWorkbook } from "../src/sheet-xlsx";

describe("CSV", () => {
  it("parses quotes, CRLF, BOM and guesses the delimiter", () => {
    expect(parseCsv('﻿a,"b ""q"", c",d\r\n1,"line\nbreak",3\n')).toEqual([
      ["a", 'b "q", c', "d"],
      ["1", "line\nbreak", "3"],
    ]);
    expect(parseCsv("a;b;c\n1;2;3")).toEqual([["a", "b", "c"], ["1", "2", "3"]]);
    expect(parseCsv("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("keeps numbers, booleans and formulas; PIN codes and long ids stay text", async () => {
    const { data, source } = await importSheetFile(Buffer.from("Item,Price,Pin,Ok\nTea,120,007,TRUE\nTotal,=SUM(B2:B2),12345678901234567,false\n"), "Prices.csv");
    expect(source).toBe("csv");
    const tab = findTab(data, null);
    expect(tab.name).toBe("Prices");
    expect(tab.cellData[1]![1]).toMatchObject({ v: 120 });
    expect(tab.cellData[1]![2]).toMatchObject({ v: "007" });
    expect(tab.cellData[1]![3]).toMatchObject({ v: true });
    expect(tab.cellData[2]![1]).toMatchObject({ f: "=SUM(B2:B2)", v: 120 });
    expect(tab.cellData[2]![2]).toMatchObject({ v: "12345678901234567" });
  });

  it("exports what cells show, quoting and guarding formula-like text", async () => {
    let wb = csvToWorkbook("a,b\n");
    wb = (await writeSheetRange(wb, { range: "A1:C2", values: [["Name", "Amount", "Note"], ["Asha, R", 1234.5, "-not a formula"]] })).data;
    wb = (await formatSheetRange(wb, { range: "B2", format: { numberFormat: "currency" } })).data;
    const { csv } = await workbookToCsv(wb);
    expect(csv).toBe('Name,Amount,Note\r\n"Asha, R","₹1,234.50",\'-not a formula\r\n');
  });

  it("tells files apart", () => {
    expect(sheetFileKind(Buffer.from("a,b"), "x.csv")).toBe("csv");
    expect(() => sheetFileKind(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]), "old.xls")).toThrow(/old Excel/);
    expect(() => sheetFileKind(Buffer.from([1, 0, 2, 3]), "x.bin")).toThrow(/isn't a spreadsheet/);
    expect(sheetTitleFromFileName("Prices 2026.xlsx")).toBe("Prices 2026");
    expect(googleSheetExportUrl("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit#gid=0")).toBe(
      "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/export?format=xlsx",
    );
    expect(googleSheetExportUrl("https://example.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345")).toBeNull();
    expect(sheetFileName('Q1: "plan"', "csv", "Tab/1")).toBe("Q1 plan - Tab 1.csv");
  });
});

describe("Excel", () => {
  async function sample(): Promise<Buffer> {
    const book = new ExcelJS.Workbook();
    const ws = book.addWorksheet("Sales", { properties: { tabColor: { argb: "FF1D4ED8" } }, views: [{ state: "frozen", xSplit: 1, ySplit: 1 }] });
    ws.getCell("A1").value = "Item";
    ws.getCell("A1").font = { bold: true, color: { argb: "FFFF0000" } };
    ws.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFF00" } };
    ws.getCell("B1").value = "Price";
    ws.getCell("B1").alignment = { horizontal: "center", wrapText: true };
    ws.getCell("B1").border = { bottom: { style: "thick", color: { argb: "FF00FF00" } } };
    ws.getCell("A2").value = "Tea";
    ws.getCell("B2").value = 120;
    ws.getCell("B2").numFmt = "₹#,##0.00";
    ws.getCell("A3").value = "Coffee";
    ws.getCell("B3").value = 80;
    ws.getCell("B4").value = { formula: "SUM(B2:B3)", result: 200 } as ExcelJS.CellFormulaValue;
    ws.getCell("C2").value = { formula: "B2*2", result: 240, shareType: "shared", ref: "C2:C3" } as never;
    ws.getCell("C3").value = { sharedFormula: "C2", result: 160 } as never;
    ws.getCell("D2").value = new Date(Date.UTC(2026, 0, 15));
    ws.getCell("E2").value = { text: "Site", hyperlink: "https://example.com/" };
    ws.getCell("E3").value = { text: "Bad", hyperlink: "javascript:alert(1)" };
    ws.mergeCells("A6:C6");
    ws.getCell("A6").value = "Merged";
    ws.getColumn(1).width = 20;
    ws.getRow(6).height = 30;
    ws.getColumn(6).hidden = true;
    const other = book.addWorksheet("Hidden", { state: "hidden" });
    other.getCell("A1").value = "x";
    return Buffer.from(await book.xlsx.writeBuffer());
  }

  it("imports values, formulas, styles, merges, sizes, freeze, links and tabs", async () => {
    const { data, warnings } = await xlsxToWorkbook(await sample());
    expect(warnings).toEqual([]);
    const tab = findTab(data, "Sales");
    expect(tab.tabColor).toBe("#1d4ed8");
    expect(tab.freeze).toMatchObject({ xSplit: 1, ySplit: 1 });
    expect(tab.mergeData).toEqual([{ startRow: 5, endRow: 5, startColumn: 0, endColumn: 2 }]);
    expect(tab.columnData?.[0]?.w).toBe(145);
    expect(tab.columnData?.[5]?.hd).toBe(1);
    expect(tab.rowData?.[5]?.h).toBe(40);
    expect(tab.cellData[3]![1]).toMatchObject({ f: "=SUM(B2:B3)", v: 200 });
    expect(tab.cellData[2]![2]).toMatchObject({ f: "=B3*2", v: 160 });
    const a1 = data.styles[tab.cellData[0]![0]!.s as string]!;
    expect(a1).toMatchObject({ bl: 1, cl: { rgb: "#ff0000" }, bg: { rgb: "#ffff00" } });
    expect(data.styles[tab.cellData[0]![1]!.s as string]).toMatchObject({ ht: 2, tb: 3, bd: { b: { s: 13, cl: { rgb: "#00ff00" } } } });
    expect(data.styles[tab.cellData[1]![1]!.s as string]).toMatchObject({ n: { pattern: "₹#,##0.00" } });
    expect(tab.cellData[1]![3]).toMatchObject({ v: 46037 });
    expect(data.styles[tab.cellData[1]![3]!.s as string]).toMatchObject({ n: { pattern: expect.any(String) } });
    expect(JSON.stringify(tab.cellData[1]![4]!.p)).toContain("https://example.com/");
    expect(tab.cellData[2]![4]).toMatchObject({ v: "Bad" });
    expect(findTab(data, "Hidden").hidden).toBe(1);
    const read = await readSheetRange(data, { tab: "Sales", range: "A1:E4" });
    expect(read.display[1]![1]).toBe("₹120.00");
    expect(read.display[1]![4]).toBe("Site");
  });

  it("round-trips through .xlsx", async () => {
    const first = (await xlsxToWorkbook(await sample())).data;
    const again = (await xlsxToWorkbook(await workbookToXlsx(first, { title: "Sales" }))).data;
    const a = findTab(first, "Sales");
    const b = findTab(again, "Sales");
    expect(b.cellData[3]![1]).toMatchObject({ f: "=SUM(B2:B3)", v: 200 });
    expect(b.mergeData).toEqual(a.mergeData);
    expect(b.freeze).toMatchObject({ xSplit: 1, ySplit: 1 });
    expect(b.columnData?.[0]?.w).toBe(145);
    expect(b.rowData?.[5]?.h).toBe(40);
    expect(again.styles[b.cellData[0]![0]!.s as string]).toMatchObject({ bl: 1, cl: { rgb: "#ff0000" }, bg: { rgb: "#ffff00" } });
    expect(JSON.stringify(b.cellData[1]![4]!.p)).toContain("https://example.com/");
    expect(findTab(again, "Hidden").hidden).toBe(1);
  });

  it("exports an editor-made sheet", async () => {
    let wb = newWorkbook(["Plan", "Notes/2026"]);
    wb = (await writeSheetRange(wb, { range: "A1:B3", values: [["Month", "Leads"], ["Jan", 10], ["Total", "=SUM(B2:B2)"]] })).data;
    wb = (await formatSheetRange(wb, { range: "A1:B1", format: { bold: true, borders: { sides: "all", style: "medium" } } })).data;
    wb = (await setSheetLayout(wb, { layout: { frozenRows: 1, merge: ["C1:D1"], columnWidths: { A: 150 } } })).data;
    const book = new ExcelJS.Workbook();
    await book.xlsx.load((await workbookToXlsx(wb)) as never);
    const ws = book.getWorksheet("Plan")!;
    expect(ws.getCell("B3").formula).toBe("SUM(B2:B2)");
    expect(ws.getCell("B3").result).toBe(10);
    expect(ws.getCell("A1").font?.bold).toBe(true);
    expect(ws.getCell("A1").border?.top?.style).toBe("medium");
    expect(ws.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(ws.getColumn(1).width).toBeCloseTo(20.71, 1);
    expect(book.worksheets.map((w) => w.name)).toEqual(["Plan", "Notes 2026"]);
  });

  it("refuses files that aren't Excel workbooks", async () => {
    const JSZip = (await import("jszip")).default;
    const zip = new JSZip();
    zip.file("hello.txt", "hi");
    await expect(importSheetFile(await zip.generateAsync({ type: "nodebuffer" }), "x.xlsx")).rejects.toThrow(/isn't an Excel workbook/);
  });
});
