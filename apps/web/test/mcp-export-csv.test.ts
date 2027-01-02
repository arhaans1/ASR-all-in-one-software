import { beforeEach, describe, expect, it, vi } from "vitest";

// export_csv: the app's "Export CSV" downloads as one MCP tool, with the core reads replaced. Checks the module and
// "Export contacts" checks, which contacts are picked, the shared column builders, and slicing big exports.
vi.mock("server-only", () => ({}));
const AG = "11111111-2222-4333-8444-555555555555";
const SUB = "33333333-2222-4333-8444-555555555555";
const U1 = "44444444-2222-4333-8444-555555555551";
const C1 = "55555555-2222-4333-8444-555555555551";
const LIST = "66666666-2222-4333-8444-555555555555";
const FORM = "77777777-2222-4333-8444-555555555555";
const OBJ = "88888888-2222-4333-8444-555555555555";
let modules = ["contacts", "opportunities", "funnels", "payments", "calendars"];
let canExport = true;
const calls: { name: string; args: unknown[] }[] = [];
const contact = (n: number) => ({
  firstName: `Asha${n}`,
  lastName: "Rao",
  email: `asha${n}@example.test`,
  phone: "+919800000000",
  companyName: null,
  tags: ["vip", "webinar"],
  source: "Ads",
  customFields: { city: "Pune" },
  createdAt: new Date("2026-12-01T20:00:00Z"),
});
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  const record =
    (name: string, result: unknown) =>
    async (_tx: unknown, ...args: unknown[]) => (calls.push({ name, args }), typeof result === "function" ? (result as () => unknown)() : result);
  return {
    ...real,
    canExportDeals: async () => canExport,
    getSmartList: async (_tx: unknown, _s: string, id: string) => (id === LIST ? { id, filter: { q: "asha", fields: [] } } : null),
    exportContacts: record("exportContacts", () => Array.from({ length: 3 }, (_, i) => contact(i + 1))),
    exportContactsByIds: record("exportContactsByIds", () => [contact(9)]),
    listCustomFields: async () => [{ key: "city", label: "City", type: "text", options: [] }],
    exportOpportunities: record("exportOpportunities", []),
    getForm: async (_tx: unknown, _s: string, id: string) => (id === FORM ? { id, name: "Webinar sign-up" } : null),
    exportSubmissions: record("exportSubmissions", []),
    submissionsCsvRows: (_rows: unknown, _tz: string, url: (id: string) => string) => [["Submitted", "Contact"], ["2026-12-01", url(C1)]],
    exportObjectRecords: async (_tx: unknown, _s: string, id: string) => {
      if (id !== OBJ) throw new Error("missing");
      return {
        object: { pluralName: "Properties", primaryLabel: "Property", fields: [{ key: "beds", label: "Beds", type: "number" }, { key: "furnished", label: "Furnished", type: "checkbox" }] },
        rows: [{ name: "Flat 4B", values: { beds: 3, furnished: true }, email: "a@example.test", phone: "", people: ["Asha Rao", null], createdAt: new Date("2026-12-02T10:00:00Z") }],
      };
    },
    transactionsCsvRows: record("transactionsCsvRows", [["Date"], ["2026-12-01 10:00"]]),
    searchAppointments: record("searchAppointments", { rows: [], total: 0 }),
  };
});

const { exportTools } = await import("../src/lib/mcp/tools-exports");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: U1,
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({
      level: "user",
      modules,
      features: {},
      permissions: [],
      subAccount: { id: SUB, name: "Asha Studio", timezone: "Asia/Kolkata" },
      scope: { agencyId: AG, subAccountId: SUB, userId: U1 },
    }),
  };
  exportTools(tool, ctx as never);
  return (args: Record<string, unknown>) => tools.get("export_csv")!({ sub_account_id: SUB, offset: 0, limit: 500, ...args }) as Promise<Record<string, unknown>>;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  canExport = true;
  modules = ["contacts", "opportunities", "funnels", "payments", "calendars"];
});

describe("export_csv", () => {
  it("contacts: the app's columns, every custom field, days in the account's time zone", async () => {
    const r = await setup()({ kind: "contacts", tag: "vip" });
    expect(called("exportContacts")[0]!.args).toEqual([SUB, { tag: "vip" }]);
    const lines = String(r.csv).split("\r\n");
    expect(lines[0]).toBe("First name,Last name,Email,Phone,Company,Tags,Source,City,Added,Other emails");
    // 20:00 UTC on 1 December is 2 December in India.
    expect(lines[1]).toBe('Asha1,Rao,asha1@example.test,+919800000000,,"vip, webinar",Ads,Pune,2026-12-02,');
    expect(r).toMatchObject({ filename: "asha-studio-contacts-" + new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()) + ".csv", total_rows: 3, returned: 3, next_offset: null });
  });

  it("contacts: a smart list's filters, with a tag on top; or ticked ids, not both", async () => {
    const run = setup();
    await run({ kind: "contacts", smart_list_id: LIST, tag: "vip" });
    expect(called("exportContacts")[0]!.args).toEqual([SUB, { q: "asha", fields: [], tag: "vip" }]);
    await run({ kind: "contacts", contact_ids: [C1] });
    expect(called("exportContactsByIds")[0]!.args).toEqual([SUB, [C1]]);
    await expect(run({ kind: "contacts", contact_ids: [C1], tag: "vip" })).rejects.toThrow(/not both/);
  });

  it("contacts and deals need Export contacts", async () => {
    canExport = false;
    const run = setup();
    await expect(run({ kind: "contacts" })).rejects.toThrow(/permission to export/);
    await expect(run({ kind: "deals" })).rejects.toThrow(/permission to export/);
    expect(called("exportContacts")).toHaveLength(0);
    expect(called("exportOpportunities")).toHaveLength(0);
  });

  it("checks the module each download lives in", async () => {
    modules = ["contacts"];
    const run = setup();
    await expect(run({ kind: "transactions" })).rejects.toThrow();
    await expect(run({ kind: "form_submissions", form_id: FORM })).rejects.toThrow();
    expect(called("transactionsCsvRows")).toHaveLength(0);
  });

  it("slices a big export, each slice with the header", async () => {
    const run = setup();
    const first = await run({ kind: "contacts", limit: 2 });
    expect(first).toMatchObject({ total_rows: 3, returned: 2, next_offset: 2 });
    const second = await run({ kind: "contacts", offset: 2, limit: 2 });
    expect(second).toMatchObject({ returned: 1, next_offset: null });
    const lines = String(second.csv).split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]!.startsWith("First name,")).toBe(true);
    expect(lines[1]!.startsWith("Asha3,")).toBe(true);
  });

  it("deals pass the pipeline and status", async () => {
    const P = "99999999-2222-4333-8444-555555555555";
    await setup()({ kind: "deals", pipeline_id: P, deal_status: "won" });
    expect(called("exportOpportunities")[0]!.args).toEqual([SUB, { pipelineId: P, status: "won" }]);
  });

  it("form submissions link each contact in the app; unknown forms are refused", async () => {
    const run = setup();
    const r = await run({ kind: "form_submissions", form_id: FORM });
    expect(r.csv).toContain(`https://crm.example.test/s/${SUB}/contacts/${C1}`);
    expect(String(r.filename).startsWith("webinar-sign-up-submissions-")).toBe(true);
    await expect(run({ kind: "form_submissions" })).rejects.toThrow(/form_id/);
    await expect(run({ kind: "form_submissions", form_id: OBJ })).rejects.toThrow(/No form/);
  });

  it("custom object records: the columns Import CSV reads", async () => {
    const run = setup();
    const r = await run({ kind: "object_records", object_id: OBJ });
    expect(String(r.csv).split("\r\n")).toEqual(["Property,Beds,Furnished,Contact email,Contact phone,Contacts,Added", "Flat 4B,3,Yes,a@example.test,,Asha Rao,2026-12-02"]);
    await expect(run({ kind: "object_records", object_id: FORM })).rejects.toThrow(/No custom object/);
  });

  it("transactions read the same filter as the page's address", async () => {
    const PR = "99999999-2222-4333-8444-555555555551";
    await setup()({ kind: "transactions", q: "asha", from: "2026-12-01", to: "2026-12-31", product_id: PR, gateway: "razorpay" });
    expect(called("transactionsCsvRows")[0]!.args).toEqual([SUB, { q: "asha", from: "2026-12-01", to: "2026-12-31", productId: PR, provider: "razorpay" }, "Asia/Kolkata"]);
  });

  it("appointments: custom range from the days, statuses checked", async () => {
    const run = setup();
    await run({ kind: "appointments", from: "2026-12-01", to: "2026-12-07", status: "booked" });
    const s = called("searchAppointments")[0]!.args[1] as { from: Date; to: Date; statuses: string[] };
    expect(s.from.toISOString()).toBe("2026-11-30T18:30:00.000Z");
    expect(s.to.toISOString()).toBe("2026-12-07T18:30:00.000Z");
    expect(s.statuses).toEqual(["booked"]);
    await expect(run({ kind: "appointments", status: "maybe" })).rejects.toThrow(/Unknown appointment status/);
  });
});
