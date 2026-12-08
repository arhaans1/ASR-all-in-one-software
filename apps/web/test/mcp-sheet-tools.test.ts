import { createAgency, createSubAccount } from "@asr/core";
import { membershipOverrides, memberships, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../../packages/db/test/helpers";

// The Sheets MCP tools against a real database, as real people (row-level security applies): create with values,
// read, write formulas, format, layout, sort, find and replace, tabs, versions, bin, and who may do what.
vi.mock("server-only", () => ({}));
const { sheetTools } = await import("../src/lib/mcp/tools-sheets");

let t: TestDb;
let owner: string;
let viewer: string;
let agencyId: string;
let subAccountId: string;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  viewer = await t.createUser("viewer@example.com");
  const as = <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: viewer, role: "user", modules: ["docs"] });
});
afterAll(async () => {
  await t?.cleanup();
});

function setup(userId: string, permissions: string[], level = "admin") {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId,
    origin: "https://crm.example.test",
    as: <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn),
    service: () => Promise.reject(new Error("not used")),
    account: async () => ({ level, modules: ["docs"], permissions, features: {}, scope: { agencyId, subAccountId, userId } }),
  };
  sheetTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

type Read = { values: unknown[][]; display: string[][]; formulas: string[][]; range: string };

describe("MCP sheet tools", () => {
  it("creates a sheet with values and formulas, reads it back, formats and lays it out", async () => {
    const run = setup(owner, ["docs.view", "docs.edit", "docs.delete"]);
    const made = (await run("create_sheet")({
      title: "Leads tracker",
      tabs: ["Leads", "Summary"],
      values: [["Name", "Deal"], ["Zara", 1200], ["Amit", "800"]],
    })) as { id: string; created: boolean; tabs: { name: string; usedRange: string | null }[]; url: string; source: string };
    expect(made).toMatchObject({ created: true, source: "mcp" });
    expect(made.tabs.map((x) => [x.name, x.usedRange])).toEqual([
      ["Leads", "A1:B3"],
      ["Summary", null],
    ]);
    expect(made.url).toBe(`https://crm.example.test/s/${subAccountId}/sheets/${made.id}`);

    await run("write_range")({ sheet_id: made.id, range: "'Summary'!A1", values: [["Total", "=SUM(Leads!B2:B10)"]] });
    const sum = (await run("read_range")({ sheet_id: made.id, range: "Summary!A1:B1" })) as Read;
    expect(sum.values).toEqual([["Total", 2000]]);
    expect(sum.formulas[0]![1]).toBe("=SUM(Leads!B2:B10)");

    await run("format_range")({ sheet_id: made.id, range: "B2:B3", format: { numberFormat: "currency", bold: true } });
    await run("set_sheet_layout")({ sheet_id: made.id, frozen_rows: 1, column_widths: { A: 200 } });
    await run("sort_range")({ sheet_id: made.id, by: [{ column: "A" }], has_header: true });
    const leads = (await run("read_range")({ sheet_id: made.id })) as Read;
    expect(leads.range).toBe("A1:B3");
    expect(leads.display).toEqual([
      ["Name", "Deal"],
      ["Amit", "₹800.00"],
      ["Zara", "₹1,200.00"],
    ]);
    const info = (await run("get_sheet")({ sheet_id: made.id })) as { tabs: { frozenRows: number }[]; revision: number };
    expect(info.tabs[0]!.frozenRows).toBe(1);

    const appended = (await run("append_rows")({ sheet_id: made.id, values: [["Neha", 500]] })) as { range: string; revision: number };
    expect(appended.range).toBe("A4:B4");
    expect(appended.revision).toBe(info.revision + 1);
    expect(((await run("read_range")({ sheet_id: made.id, range: "Summary!B1" })) as Read).values).toEqual([[2500]]);

    const replaced = (await run("find_replace_in_sheet")({ sheet_id: made.id, find: "Neha", replace: "Neha S" })) as { cells: number };
    expect(replaced.cells).toBe(1);
    await run("clear_range")({ sheet_id: made.id, range: "A4:B4" });
    expect(((await run("read_range")({ sheet_id: made.id, range: "Summary!B1" })) as Read).values).toEqual([[2000]]);
  });

  it("manages tabs, versions, copies and the bin", async () => {
    const run = setup(owner, ["docs.view", "docs.edit", "docs.delete"]);
    const { id } = (await run("create_sheet")({ title: "Budget" })) as { id: string };
    await run("add_sheet_tab")({ sheet_id: id, name: "Q2", position: 0 });
    await run("rename_sheet_tab")({ sheet_id: id, tab: "Q2", name: "April–June", position: 1 });
    expect(((await run("get_sheet")({ sheet_id: id })) as { tabs: { name: string }[] }).tabs.map((x) => x.name)).toEqual(["Sheet1", "April–June"]);
    await expect(run("rename_sheet_tab")({ sheet_id: id, tab: "Nope", name: "x" })).rejects.toThrow(/no tab called "Nope"/);

    await run("write_range")({ sheet_id: id, range: "A1", values: [["v1"]] });
    await run("save_sheet_version")({ sheet_id: id, name: "Before changes" });
    await run("delete_sheet_tab")({ sheet_id: id, tab: "April–June" });
    const versions = (await run("list_sheet_versions")({ sheet_id: id })) as { versions: { id: string; label: string | null; tabs: number }[] };
    const named = versions.versions.find((v) => v.label === "Before changes")!;
    expect(named.tabs).toBe(2);
    await run("restore_sheet_version")({ sheet_id: id, version_id: named.id });
    expect(((await run("get_sheet")({ sheet_id: id })) as { tabs: unknown[] }).tabs).toHaveLength(2);

    const copy = (await run("copy_sheet")({ sheet_id: id })) as { id: string; title: string };
    expect(copy.title).toBe("Copy of Budget");
    await run("update_sheet")({ sheet_id: copy.id, title: "Budget 2027", library_folder: "general" });
    expect(((await run("list_sheets")({ query: "2027" })) as { sheets: { title: string }[] }).sheets.map((s) => s.title)).toEqual(["Budget 2027"]);

    await run("delete_sheet")({ sheet_id: id });
    expect(((await run("list_sheets")({ in_bin: true })) as { sheets: { id: string }[] }).sheets.map((s) => s.id)).toEqual([id]);
    await run("restore_sheet")({ sheet_id: id });
    await run("delete_sheet")({ sheet_id: id });
    expect(await run("delete_sheet")({ sheet_id: id, forever: true })).toEqual({ deleted: true, id });
  });

  it("imports CSV text, base64 Excel and links, and exports Excel and CSV", async () => {
    const run = setup(owner, ["docs.view", "docs.edit", "docs.delete"]);
    const fromCsv = (await run("import_sheet")({ csv: "Item,Price\nTea,120\nCoffee,80\nTotal,=SUM(B2:B3)\n", title: "Cafe prices" })) as {
      id: string;
      format: string;
      source: string;
      title: string;
      tabs: { name: string; usedRange: string }[];
    };
    expect(fromCsv).toMatchObject({ format: "csv", source: "csv", title: "Cafe prices" });
    expect(fromCsv.tabs[0]!.usedRange).toBe("A1:B4");
    expect(((await run("read_range")({ sheet_id: fromCsv.id, range: "B4" })) as Read).values).toEqual([[200]]);
    const versions = (await run("list_sheet_versions")({ sheet_id: fromCsv.id })) as { versions: { label: string | null }[] };
    expect(versions.versions.map((v) => v.label)).toContain("Imported");

    const xlsx = (await run("export_sheet")({ sheet_id: fromCsv.id, format: "xlsx" })) as { base64: string; fileName: string; mimeType: string; downloadUrl: string };
    expect(xlsx.fileName).toBe("Cafe prices.xlsx");
    expect(xlsx.downloadUrl).toBe(`https://crm.example.test/s/${subAccountId}/sheets/${fromCsv.id}/export?format=xlsx`);
    const back = (await run("import_sheet")({ base64: xlsx.base64, file_name: "Cafe copy.xlsx", library_folder: "general" })) as { id: string; format: string; title: string };
    expect(back).toMatchObject({ format: "xlsx", title: "Cafe copy" });
    const read = (await run("read_range")({ sheet_id: back.id })) as Read;
    expect(read.values).toEqual([["Item", "Price"], ["Tea", 120], ["Coffee", 80], ["Total", 200]]);
    expect(read.formulas[3]![1]).toBe("=SUM(B2:B3)");

    const csv = (await run("export_sheet")({ sheet_id: back.id, format: "csv" })) as { csv: string; fileName: string };
    expect(csv.csv).toBe("Item,Price\r\nTea,120\r\nCoffee,80\r\nTotal,200\r\n");
    expect(csv.fileName).toBe("Cafe copy.csv");

    // Links go through the checked downloader; a Google Sheets link becomes its Excel export.
    const asked: string[] = [];
    const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
    const tool = ((name: string, _d: string, _i: unknown, fn: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, fn)) as never;
    const ctx = {
      userId: owner,
      origin: "https://crm.example.test",
      as: <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn),
      account: async () => ({ level: "admin", modules: ["docs"], permissions: ["docs.view", "docs.edit"], features: {}, scope: { agencyId, subAccountId, userId: owner } }),
    };
    sheetTools(tool, ctx as never, { download: async (u: string) => (asked.push(u), { data: Buffer.from(xlsx.base64, "base64"), name: "export" }) });
    const linked = (await tools.get("import_sheet")!({ url: "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit" })) as { title: string; format: string };
    expect(asked).toEqual(["https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/export?format=xlsx"]);
    expect(linked).toMatchObject({ format: "xlsx", title: "export" });
    await expect(run("import_sheet")({ csv: "a", base64: "YQ==" })).rejects.toThrow(/one of url, base64 or csv/);
  });

  it("comments on cells: add, reply, edit, resolve, list and delete; viewers comment too", async () => {
    const run = setup(owner, ["docs.view", "docs.edit", "docs.delete"]);
    const { id } = (await run("create_sheet")({ title: "Budget", tabs: ["Costs", "Notes"], values: [["Item", "Cost"]] })) as { id: string };
    type Thread = { id: string; body: string; tab: string; cell: string; resolved: boolean; replies: { id: string; body: string }[] };
    const added = (await run("add_sheet_comment")({ sheet_id: id, cell: "'Notes'!C4:D9", body: "Check this" })) as Thread & { added: boolean };
    expect(added).toMatchObject({ added: true, tab: "Notes", cell: "C4", body: "Check this", resolved: false });
    const onFirst = (await run("add_sheet_comment")({ sheet_id: id, cell: "B1", body: "Cost in rupees?" })) as Thread;
    expect(onFirst).toMatchObject({ tab: "Costs", cell: "B1" });

    const viewOnly = setup(viewer, ["docs.view"], "user");
    const reply = (await viewOnly("reply_sheet_comment")({ comment_id: added.id, body: "Looks fine" })) as { id: string; thread: Thread };
    expect(reply.thread.replies.map((r) => r.body)).toEqual(["Looks fine"]);
    await expect(run("edit_sheet_comment")({ comment_id: reply.id, body: "Mine now" })).rejects.toThrow();
    const edited = (await viewOnly("edit_sheet_comment")({ comment_id: reply.id, body: "Looks fine to me" })) as { thread: Thread };
    expect(edited.thread.replies[0]!.body).toBe("Looks fine to me");

    // Resolving through a reply resolves the thread; resolved threads can be left out of the list.
    expect(((await viewOnly("resolve_sheet_comment")({ comment_id: reply.id })) as { thread: Thread }).thread.resolved).toBe(true);
    const open = (await run("list_sheet_comments")({ sheet_id: id, include_resolved: false })) as { threads: Thread[] };
    expect(open.threads.map((x) => x.cell)).toEqual(["B1"]);
    expect(((await run("resolve_sheet_comment")({ comment_id: added.id, resolved: false })) as { thread: Thread }).thread.resolved).toBe(false);

    // A viewer can't delete someone else's thread; docs.delete can.
    await expect(viewOnly("delete_sheet_comment")({ comment_id: onFirst.id })).rejects.toThrow();
    expect(await run("delete_sheet_comment")({ comment_id: added.id })).toMatchObject({ deleted: true, threadDeleted: true, sheetId: id });
    expect(((await run("list_sheet_comments")({ sheet_id: id })) as { threads: Thread[] }).threads.map((x) => x.id)).toEqual([onFirst.id]);
    await expect(run("add_sheet_comment")({ sheet_id: id, cell: "nope", body: "x" })).rejects.toThrow();
  });

  it("view only: reads but can't change; the database refuses even when the app would allow it", async () => {
    const run = setup(owner, ["docs.view", "docs.edit", "docs.delete"]);
    const { id } = (await run("create_sheet")({ title: "Prices", values: [["Plan", "Price"]] })) as { id: string };
    const viewOnly = setup(viewer, ["docs.view"], "user");
    expect(((await viewOnly("read_range")({ sheet_id: id })) as Read).values).toEqual([["Plan", "Price"]]);
    await expect(viewOnly("write_range")({ sheet_id: id, range: "A2", values: [["x"]] })).rejects.toThrow(/can read sheets/);
    await expect(viewOnly("delete_sheet")({ sheet_id: id })).rejects.toThrow(/Only people who can delete/);

    // The member's docs.edit denied in the database: even a tool that thinks it may edit is refused by RLS.
    const m = (await t.admin.select().from(memberships)).find((x) => x.userId === viewer && x.subAccountId === subAccountId);
    await t.admin.insert(membershipOverrides).values({ membershipId: m!.id, permissionKey: "docs.edit", effect: "deny" }).onConflictDoUpdate({ target: [membershipOverrides.membershipId, membershipOverrides.permissionKey], set: { effect: "deny" } });
    const sneaky = setup(viewer, ["docs.view", "docs.edit"], "user");
    await expect(sneaky("write_range")({ sheet_id: id, range: "A2", values: [["x"]] })).rejects.toThrow(/view this sheet but not edit/);
    await expect(sneaky("create_sheet")({ title: "Nope" })).rejects.toThrow(/can't create sheets/);
  });
});
