import { describe, expect, it } from "vitest";
import {
  addSheetTab,
  appendSheetRows,
  clearSheetRange,
  deleteSheetTab,
  findReplaceInSheet,
  formatSheetRange,
  readSheetRange,
  renameSheetTab,
  setSheetLayout,
  sortSheetRange,
  writeSheetRange,
} from "../src/sheet-engine";
import { cellName, cleanWorkbook, columnIndex, columnLetters, findTab, newWorkbook, parseA1, stableJson, usedRange, workbookText } from "../src/sheet-format";
import { mergeSheetSnapshots } from "../src/sheet-merge";

describe("sheet format", () => {
  it("parses A1 ranges, whole rows and columns, and tab names", () => {
    expect(columnLetters(0)).toBe("A");
    expect(columnLetters(27)).toBe("AB");
    expect(columnIndex("AB")).toBe(27);
    expect(cellName(0, 0)).toBe("A1");
    expect(parseA1("B2:D10").range).toEqual({ startRow: 1, endRow: 9, startColumn: 1, endColumn: 3 });
    expect(parseA1("'My tab'!C3")).toMatchObject({ tab: "My tab", range: { startRow: 2, endRow: 2, startColumn: 2, endColumn: 2 } });
    expect(parseA1("B:B", { rows: 50, columns: 26 }).range).toEqual({ startRow: 0, endRow: 49, startColumn: 1, endColumn: 1 });
    expect(parseA1("3:4", { rows: 50, columns: 10 }).range).toEqual({ startRow: 2, endRow: 3, startColumn: 0, endColumn: 9 });
    expect(() => parseA1("hello")).toThrow(/isn't a range/);
    expect(() => parseA1("B")).toThrow(/isn't a cell/);
  });

  it("keeps known keys only, safe links only, and bounds sizes", () => {
    const wb = cleanWorkbook({
      id: "wb1",
      evil: "x",
      sheetOrder: ["s1", "s1", "nope"],
      styles: { a1: { bl: 1, "bad key": 1, cl: { rgb: "#ff0000" } } },
      sheets: {
        s1: {
          id: "s1",
          name: "Data/2026",
          rowCount: 5,
          columnCount: 3,
          cellData: { 0: { 0: { v: "Hi", s: "a1", junk: 1 }, 9: { f: "=1+1", v: 2 }, 1: { f: "1+1" } }, 20: { 0: { v: Infinity } } },
          mergeData: [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }, { startRow: 1, endRow: 2, startColumn: 0, endColumn: 1 }],
        },
      },
      resources: [{ name: "SHEET_HYPER_LINK_PLUGIN", data: JSON.stringify({ s1: [{ id: "l1", payload: "javascript:alert(1)" }, { id: "l2", payload: "https://ok.example" }] }) }],
    });
    expect(Object.keys(wb)).not.toContain("evil");
    expect(wb.sheetOrder).toEqual(["s1"]);
    const tab = wb.sheets.s1!;
    expect(tab.name).toBe("Data 2026");
    expect(tab.cellData[0]![0]).toEqual({ v: "Hi", s: "a1" });
    expect(tab.cellData[0]![1]).toBeUndefined(); // a formula must start with "="
    expect(tab.cellData[20]![0]).toEqual({ v: null });
    expect(tab.columnCount).toBe(10); // grows to fit J1
    expect(tab.rowCount).toBe(21);
    expect(tab.mergeData).toEqual([{ startRow: 1, endRow: 2, startColumn: 0, endColumn: 1 }]);
    expect(wb.styles.a1).toEqual({ bl: 1, cl: { rgb: "#ff0000" } });
    expect(wb.resources![0]!.data).not.toContain("javascript");
    expect(wb.resources![0]!.data).toContain("https://ok.example");
    expect(() => cleanWorkbook({ sheets: {} })).toThrow(/at least one tab/);
  });

  it("summarises the text and compares snapshots whatever the key order", () => {
    const wb = newWorkbook(["Leads"]);
    const tab = findTab(wb, "leads");
    tab.cellData = { 0: { 0: { v: "Name" }, 1: { v: "City" } }, 1: { 0: { v: "Asha" }, 1: { v: "Pune" } } };
    expect(workbookText(wb)).toBe("Leads\nName City\nAsha Pune");
    expect(usedRange(tab)).toEqual({ startRow: 0, endRow: 1, startColumn: 0, endColumn: 1 });
    expect(stableJson({ b: 1, a: [{ d: 1, c: 2 }] })).toBe(stableJson({ a: [{ c: 2, d: 1 }], b: 1 }));
  });
});

describe("sheet merge", () => {
  const base = () => {
    const wb = newWorkbook(["One"]);
    wb.sheets[wb.sheetOrder[0]!]!.cellData = { 0: { 0: { v: "a" }, 1: { v: "b" } }, 1: { 0: { v: 1 } } };
    return wb;
  };

  it("takes each side's changes and lets yours win on the same cell", () => {
    const b = base();
    const id = b.sheetOrder[0]!;
    const mine = structuredClone(b);
    const theirs = structuredClone(b);
    mine.sheets[id]!.cellData[0]![0] = { v: "mine" };
    mine.sheets[id]!.cellData[1]![0] = { v: 2 };
    theirs.sheets[id]!.cellData[0]![1] = { v: "theirs" };
    theirs.sheets[id]!.cellData[1]![0] = { v: 3 };
    theirs.sheets[id]!.freeze = { xSplit: 0, ySplit: 1, startRow: 1, startColumn: -1 };
    const { data, conflicts } = mergeSheetSnapshots(b, mine, theirs);
    const cells = data.sheets[id]!.cellData;
    expect(cells[0]![0]).toEqual({ v: "mine" });
    expect(cells[0]![1]).toEqual({ v: "theirs" });
    expect(cells[1]![0]).toEqual({ v: 2 });
    expect(data.sheets[id]!.freeze?.ySplit).toBe(1);
    expect(conflicts).toBe(1);
  });

  it("keeps tabs added on either side and drops deleted ones", () => {
    const b = addSheetTab(base(), { name: "Two" }).data;
    const mine = addSheetTab(b, { name: "Mine" }).data;
    const theirs = deleteSheetTab(addSheetTab(b, { name: "Theirs" }).data, { tab: "Two" }).data;
    const { data } = mergeSheetSnapshots(b, mine, theirs);
    expect(data.sheetOrder.map((i) => data.sheets[i]!.name)).toEqual(["One", "Mine", "Theirs"]);
  });
});

describe("sheet engine", () => {
  it("writes values and formulas, recalculates and reads them back", async () => {
    let wb = newWorkbook(["Sales"]);
    wb = (await writeSheetRange(wb, { range: "A1", values: [["Item", "Qty", "Price", "Total"], ["Pen", 3, "10.5", "=B2*C2"], ["Book", "1", 250, "=B3*C3"]] })).data;
    wb = (await writeSheetRange(wb, { range: "D4", values: [["=SUM(D2:D3)"]] })).data;
    const read = await readSheetRange(wb, { tab: "Sales" });
    expect(read.range).toBe("A1:D4");
    expect(read.values[1]).toEqual(["Pen", 3, 10.5, 31.5]);
    expect(read.values[3]![3]).toBe(281.5);
    expect(read.formulas[3]![3]).toBe("=SUM(D2:D3)");

    wb = (await appendSheetRows(wb, { values: [["Bag", 2, 100]] })).data;
    expect((await readSheetRange(wb, { range: "A5:C5" })).values).toEqual([["Bag", 2, 100]]);
  });

  it("formats, lays out, sorts, finds and replaces, and clears", async () => {
    let wb = newWorkbook();
    wb = (await writeSheetRange(wb, { range: "A1", values: [["Name", "Amount"], ["Zed", 1200], ["Amy", 300.5]] })).data;
    wb = (await formatSheetRange(wb, { range: "A1:B1", format: { bold: true, background: "#fde68a", horizontalAlign: "center", borders: { sides: "all" } } })).data;
    wb = (await formatSheetRange(wb, { range: "B2:B3", format: { numberFormat: "currency" } })).data;
    wb = (await setSheetLayout(wb, { layout: { frozenRows: 1, columnWidths: { A: 180 }, merge: ["D1:E1"] } })).data;
    wb = (await sortSheetRange(wb, { range: "A1:B3", by: [{ column: "A" }], hasHeader: true })).data;
    const tab = findTab(wb, null);
    expect(tab.freeze?.ySplit).toBe(1);
    expect(tab.columnData?.[0]?.w).toBe(180);
    expect(tab.mergeData).toEqual([{ startRow: 0, endRow: 0, startColumn: 3, endColumn: 4 }]);
    const read = await readSheetRange(wb, { range: "A1:B3" });
    expect(read.values.map((r) => r[0])).toEqual(["Name", "Amy", "Zed"]);
    expect(read.display[2]![1]).toBe("₹1,200.00");
    const style = wb.styles[tab.cellData[0]![0]!.s as string];
    expect(style).toMatchObject({ bl: 1, bg: { rgb: "#fde68a" }, ht: 2 });

    const replaced = await findReplaceInSheet(wb, { find: "amy", replace: "Amelia" });
    expect(replaced.cells).toBe(1);
    wb = replaced.data;
    expect((await readSheetRange(wb, { range: "A2" })).values).toEqual([["Amelia"]]);

    wb = (await clearSheetRange(wb, { range: "A2:B2" })).data;
    expect((await readSheetRange(wb, { range: "A2:B2" })).values).toEqual([[null, null]]);
  });

  it("adds, renames and deletes tabs", () => {
    let wb = newWorkbook();
    wb = addSheetTab(wb, { name: "Summary" }).data;
    expect(() => addSheetTab(wb, { name: "summary" })).toThrow(/already a tab/);
    wb = renameSheetTab(wb, { tab: "Summary", name: "Totals" }).data;
    expect(wb.sheetOrder.map((i) => wb.sheets[i]!.name)).toEqual(["Sheet1", "Totals"]);
    wb = deleteSheetTab(wb, { tab: "Sheet1" }).data;
    expect(() => deleteSheetTab(wb, { tab: "Totals" })).toThrow(/at least one tab/);
  });
});
