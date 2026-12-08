import { createAgency } from "@asr/core";
import { platformAdmins, withService, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../../packages/db/test/helpers";

// The support ticket MCP tools (docs/SUPPORT.md) against a real database, as real people: a customer raises and
// answers a ticket, support staff work it from the inbox.
vi.mock("server-only", () => ({}));
const { supportTools } = await import("../src/lib/mcp/tools-support");

let t: TestDb;
let staff: string;
let owner: string;
let outsider: string;
let agencyId: string;

beforeAll(async () => {
  t = await createTestDb();
  staff = await t.createUser("support-mcp@example.com");
  owner = await t.createUser("owner-mcp@example.com");
  outsider = await t.createUser("outsider-mcp@example.com");
  await t.admin.insert(platformAdmins).values({ userId: staff, role: "support" });
  agencyId = await withUser(t.admin, { sub: owner }, (tx) => createAgency(tx, { name: "MCP Agency", slug: "mcp-agency" }));
});
afterAll(async () => {
  await t?.cleanup();
});

function setup(userId: string) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId, origin: "https://crm.example.test", as: <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn), service: <T,>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn) };
  supportTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP support tools", () => {
  it("a customer raises and answers a ticket; staff reply, note, assign and solve it from the inbox", async () => {
    const c = setup(owner);
    const s = setup(staff);
    const o = setup(outsider);
    const made = (await c("create_support_ticket")({ agency_id: agencyId, subject: "Domain won't verify", message: "It says pending for a day", urgent: true })) as { id: string; number: number };
    expect(made.number).toBeGreaterThan(1000);
    await expect(o("create_support_ticket")({ agency_id: agencyId, subject: "x", message: "x" })).rejects.toThrow("You can't raise tickets here.");
    await expect(o("get_support_ticket")({ ticket: String(made.number) })).rejects.toThrow("No ticket with that number");

    const inbox = (await s("list_support_inbox")({})) as { threads: { number: number; priority: string }[]; counts: { open: number } };
    expect(inbox.threads.find((x) => x.number === made.number)).toMatchObject({ priority: "high" });
    await expect(c("list_support_inbox")({})).rejects.toThrow("Only ASR support staff");

    await s("add_support_note")({ ticket: `#${made.number}`, note: "DNS looks wrong" });
    expect(await s("reply_support_ticket")({ ticket: made.id, message: "Please add the TXT record again" })).toMatchObject({ as: "staff" });
    const seen = (await c("get_support_ticket")({ ticket: String(made.number) })) as { status: string; messages: { from: string; body: string }[] };
    expect(seen.status).toBe("pending");
    expect(seen.messages.map((m) => m.body)).toEqual(["It says pending for a day", "Please add the TXT record again"]);

    expect(await c("reply_support_ticket")({ ticket: String(made.number), message: "Done" })).toMatchObject({ as: "customer" });
    const staffList = (await s("list_support_staff")({})) as { staff: { userId: string }[] };
    expect(staffList.staff.map((x) => x.userId)).toContain(staff);
    expect(await s("assign_support_ticket")({ ticket: String(made.number), to: "me" })).toMatchObject({ assignedTo: staff });
    await expect(s("assign_support_ticket")({ ticket: String(made.number), to: owner })).rejects.toThrow("Pick someone from the support team.");
    expect(await s("set_support_status")({ ticket: String(made.number), status: "solved" })).toMatchObject({ status: "solved" });
    const mine = (await c("list_support_tickets")({ agency_id: agencyId })) as { tickets: { number: number; status: string }[] };
    expect(mine.tickets).toEqual([expect.objectContaining({ number: made.number, status: "solved" })]);
    await expect(s("set_support_staff")({ email: "outsider-mcp@example.com" })).rejects.toThrow("Only the platform owner");
  });

  it("asks the help assistant (no AI key: matching articles), carries the chat on, then hands it to a person", async () => {
    vi.stubEnv("SUPPORT_AI_API_KEY", "");
    const c = setup(owner);
    const s = setup(staff);
    await expect(c("ask_support")({ question: "How do I verify a domain?" })).rejects.toThrow("Give sub_account_id");
    await expect(setup(outsider)("ask_support")({ agency_id: agencyId, question: "hi" })).rejects.toThrow();
    const asked = (await c("ask_support")({ agency_id: agencyId, question: "How do I verify a domain?" })) as { conversation_id: string; answer: string; suggest_human: boolean };
    expect(asked).toMatchObject({ suggest_human: true });
    expect(asked.answer).toContain("support team");
    expect(((await c("list_support_tickets")({ agency_id: agencyId })) as { tickets: { id: string }[] }).tickets.some((x) => x.id === asked.conversation_id)).toBe(false);
    const again = (await c("ask_support")({ conversation_id: asked.conversation_id, question: "Still stuck" })) as { conversation_id: string; answer: string };
    expect(again.conversation_id).toBe(asked.conversation_id);
    // Staff don't see it as waiting until it's handed over.
    const waiting = async () => ((await s("list_support_inbox")({})) as { threads: { id: string }[] }).threads.some((x) => x.id === asked.conversation_id);
    expect(await waiting()).toBe(false);
    expect(await c("request_human_support")({ conversation_id: asked.conversation_id })).toMatchObject({ kind: "chat", status: "open" });
    expect(await waiting()).toBe(true);
    const mine = (await c("list_support_tickets")({ agency_id: agencyId })) as { tickets: { id: string; kind: string }[] };
    expect(mine.tickets.find((x) => x.id === asked.conversation_id)).toMatchObject({ kind: "chat" });
    const later = (await c("ask_support")({ conversation_id: asked.conversation_id, question: "Any news?" })) as { status: string; answer?: string };
    expect(later).toMatchObject({ status: "open" });
    expect(later.answer).toBeUndefined();
    expect(await c("request_human_support")({ conversation_id: asked.conversation_id, as_ticket: true })).toMatchObject({ kind: "ticket" });
    vi.unstubAllEnvs();
  });
});
