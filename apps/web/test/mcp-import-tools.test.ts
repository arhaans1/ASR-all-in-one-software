import { beforeEach, describe, expect, it, vi } from "vitest";

// Contact and deal imports, the phone fix and the team's calendar actions as MCP tools, with the core functions
// replaced: the module and permission checks, and the rows / options handed to the same functions the app uses.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const PIPE = "22222222-2222-4333-8444-555555555555";
const CAL = "33333333-2222-4333-8444-555555555555";
const CONTACT = "44444444-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  const log = (...a: unknown[]) => void calls.push(a);
  return {
    ...real,
    importContacts: async (_tx: unknown, scope: unknown, rows: unknown, options: unknown) => (log("contacts", scope, rows, options), { created: 1, updated: 0, skipped: 0, errors: [] }),
    importOpportunities: async (_tx: unknown, _scope: unknown, rows: unknown, options: unknown) => (log("deals", rows, options), { created: 1, updated: 0, skipped: 0, contactsCreated: 1, errors: [] }),
    normalizeContactPhones: async (_tx: unknown, sub: string, o: unknown) => (log("phones", sub, o), { checked: 3, changed: 2, left: 1, sample: [{ id: "x", from: "98765 43210", to: "+919876543210" }] }),
    bookAppointmentForContact: async (_tx: unknown, scope: unknown, input: unknown) => (log("book", scope, input), { appointmentId: "appt-1", appointmentIds: (input as { repeat?: unknown }).repeat ? ["appt-1", "appt-2"] : ["appt-1"], calendarName: "Discovery call" }),
    pushAppointment: async (_tx: unknown, id: string) => (log("push", id), "created"),
    disconnectCalendar: async (_tx: unknown, sub: string, id: string) => log("disconnect", sub, id),
  };
});

const { importTools } = await import("../src/lib/mcp/tools-imports");

type Run = (args: Record<string, unknown>) => Promise<unknown>;
function setup(o: { level?: string; modules?: string[]; permissions?: string[] } = {}) {
  const tools = new Map<string, Run>();
  const tool = ((name: string, _d: string, _i: unknown, run: Run) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "me",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({
      level: o.level ?? "admin",
      modules: o.modules ?? ["contacts", "opportunities", "calendars"],
      permissions: o.permissions ?? ["calendars.book"],
      scope: { agencyId: "a", subAccountId: SUB, userId: "me" },
    }),
  };
  importTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP import tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("imports contact rows with their spreadsheet line numbers and options", async () => {
    const r = await setup({ level: "user" })("import_contacts")({
      rows: [{ full_name: "Asha Rao", email: "asha@x.in", tags: "lead, webinar", custom: { city: "Pune" } }, { phone: "98765 43210" }],
      on_duplicate: "update",
      add_tags: ["imported"],
      first_line: 2,
    });
    expect(r).toEqual({ created: 1, updated: 0, skipped: 0, errors: [] });
    expect(calls[0]).toEqual([
      "contacts",
      { agencyId: "a", subAccountId: SUB, userId: "me" },
      [
        { line: 2, firstName: undefined, lastName: undefined, fullName: "Asha Rao", email: "asha@x.in", phone: undefined, companyName: undefined, source: undefined, tags: "lead, webinar", custom: { city: "Pune" } },
        { line: 3, firstName: undefined, lastName: undefined, fullName: undefined, email: undefined, phone: "98765 43210", companyName: undefined, source: undefined, tags: undefined, custom: undefined },
      ],
      { onDuplicate: "update", addTags: ["imported"] },
    ]);
  });

  it("imports deals into a pipeline (numbers become text, like a spreadsheet cell)", async () => {
    await setup()("import_opportunities")({ pipeline_id: PIPE, rows: [{ title: "Website", stage: "Proposal", value: 125000, email: "asha@x.in" }], on_duplicate: "skip", create_contacts: false, add_tags: [], first_line: 5 });
    expect(calls[0]).toMatchObject(["deals", [{ line: 5, title: "Website", stage: "Proposal", value: "125000", email: "asha@x.in" }], { pipelineId: PIPE, onDuplicate: "skip", createContacts: false, addTags: [] }]);
  });

  it("needs the module in the plan", async () => {
    await expect(setup({ modules: ["contacts"] })("import_opportunities")({ pipeline_id: PIPE, rows: [{ title: "x" }], first_line: 2 })).rejects.toThrow(/Opportunities|Deals|isn't/);
    await expect(setup({ modules: ["opportunities"] })("import_contacts")({ rows: [{ email: "a@b.in" }], first_line: 2 })).rejects.toThrow(/isn't/);
    expect(calls).toEqual([]);
  });

  it("previews or applies the phone fix, admins only", async () => {
    await expect(setup({ level: "user" })("fix_contact_phones")({ apply: false })).rejects.toThrow(/Only admins/);
    expect(await setup()("fix_contact_phones")({ apply: false })).toMatchObject({ applied: false, changed: 2, left: 1 });
    await setup()("fix_contact_phones")({ apply: true });
    expect(calls).toEqual([["phones", SUB, { apply: false }], ["phones", SUB, { apply: true }]]);
  });
});

describe("MCP team calendar tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("books for a contact with Book and move appointments, then adds it to the connected calendar", async () => {
    await expect(setup({ permissions: [] })("book_appointment_for_contact")({ calendar_id: CAL, contact_id: CONTACT, starts_at: "2026-12-20T15:30:00+05:30" })).rejects.toThrow(/permission to book/);
    const r = await setup()("book_appointment_for_contact")({ calendar_id: CAL, contact_id: CONTACT, starts_at: "2026-12-20T15:30:00+05:30", host_user_id: null, notes: "", send_confirmation: false });
    expect(r).toEqual({ appointment_id: "appt-1", calendar: "Discovery call", calendar_sync: "created" });
    expect(calls).toEqual([
      ["book", { subAccountId: SUB, userId: "me" }, { calendarId: CAL, contactId: CONTACT, startsAt: new Date("2026-12-20T10:00:00Z"), hostUserId: null, notes: "", sendConfirmation: false, durationMinutes: null, repeat: null }],
      ["push", "appt-1"],
    ]);
    calls.length = 0;
    const s = await setup()("book_appointment_for_contact")({ calendar_id: CAL, contact_id: CONTACT, starts_at: "2026-12-20T15:30:00+05:30", repeat_every: "week", repeat_times: 2, duration_minutes: 45 });
    expect(s).toEqual({ appointment_id: "appt-1", appointment_ids: ["appt-1", "appt-2"], calendar: "Discovery call", calendar_sync: ["created", "created"] });
    expect(calls.map((c) => c[0])).toEqual(["book", "push", "push"]);
    expect((calls[0]![2] as { repeat: unknown }).repeat).toEqual({ every: "week", times: 2 });
    expect((calls[0]![2] as { durationMinutes: unknown }).durationMinutes).toBe(45);
  });

  it("disconnects a calendar's sync", async () => {
    await setup({ level: "user" })("disconnect_calendar_sync")({ calendar_id: CAL });
    expect(calls).toEqual([["disconnect", SUB, CAL]]);
  });
});
