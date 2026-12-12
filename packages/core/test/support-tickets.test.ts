import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleResendInbound, htmlToPlain, parseSupportReplyAddress, runSupportEmails, supportAgencyEmail, supportCustomerEmail, supportReplyAddress, supportStaffEmail } from "../src/support-tickets";

const THREAD = "0f9c2a4e-1b2c-4d3e-8f00-123456789abc";
const SECRET = Buffer.from("inbound-secret-for-tests").toString("base64");

beforeEach(() => {
  vi.stubEnv("APP_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "help.example.com");
  vi.stubEnv("RESEND_INBOUND_SECRET", `whsec_${SECRET}`);
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("APP_URL", "https://app.example.com");
});
afterEach(() => vi.unstubAllEnvs());

function signed(body: string) {
  const id = "msg_1";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", Buffer.from(SECRET, "base64")).update(`${id}.${timestamp}.${body}`).digest("base64");
  return { id, timestamp, signature: `v1,${sig}` };
}

describe("support reply addresses", () => {
  it("are signed per thread and read back only when untouched and on our domain", () => {
    const address = supportReplyAddress(THREAD)!;
    expect(address).toMatch(/^t[0-9a-f]{32}\.[0-9a-f]{16}@help\.example\.com$/);
    expect(parseSupportReplyAddress(address)).toBe(THREAD);
    expect(parseSupportReplyAddress(`ASR Support <${address.toUpperCase()}>`)).toBe(THREAD);
    expect(parseSupportReplyAddress(address.replace(/\.[0-9a-f]{4}/, ".0000"))).toBeNull();
    expect(parseSupportReplyAddress(address.replace("help.example.com", "evil.example.com"))).toBeNull();
    vi.stubEnv("SUPPORT_EMAIL_DOMAIN", "");
    expect(supportReplyAddress(THREAD)).toBeNull();
  });
});

describe("support emails", () => {
  const row = { message_id: "m1", thread_id: THREAD, number: 1042, subject: "Import fails", body: "Try again now", author_name: "Riya", to_email: "a@example.com", to_name: "Asha", agency_name: "Agency", sub_account_name: "Client", refs: ["<one@x>", "<two@x>"] };

  it("copy of a new ticket and a staff reply, threaded, with the signed Reply-To", () => {
    const opened = supportCustomerEmail({ ...row, kind: "opened" }, "https://app.example.com/support/x");
    expect(opened.subject).toBe("[Ticket #1042] We've got your request: Import fails");
    expect(opened.replyTo).toBe(supportReplyAddress(THREAD));
    const reply = supportCustomerEmail({ ...row, kind: "reply" }, null);
    expect(reply.subject).toBe("Re: [Ticket #1042] Import fails");
    expect(reply.text).toContain("Try again now\n\nRiya\nASR Support");
    expect(reply.headers).toEqual({ "In-Reply-To": "<two@x>", References: "<one@x> <two@x>" });
    const staff = supportStaffEmail({ notification_id: "n", kind: "customer_reply", thread_id: THREAD, number: 7, subject: "Hi", to_email: "s@example.com", to_name: "S", requester_name: "Asha", agency_name: "Agency", sub_account_name: null, last_body: "Still broken" });
    expect(staff.subject).toBe("The customer replied: #7 Hi");
    expect(staff.text).toContain(`https://app.example.com/admin/support/${THREAD}`);
  });

  it("a client account's ticket: the customer hears from the agency, never ASR; the agency gets the ticket with a link", () => {
    const reply = supportCustomerEmail({ ...row, kind: "reply", desk: "agency", team_name: "Agency Support" }, null);
    expect(reply.fromName).toBe("Agency Support");
    expect(reply.text).toContain("Try again now\n\nRiya\nAgency Support");
    expect(reply.text).not.toContain("ASR");
    const toAgency = supportAgencyEmail({ message_id: "m2", thread_id: THREAD, number: 1043, subject: "Import fails", kind: "new", body: "CSV won't load", to_email: "help@agency.example", requester_name: "Asha", requester_email: "asha@example.com", agency_id: "ag-1", agency_name: "Agency", sub_account_name: "Client" });
    expect(toAgency).toMatchObject({ to: "help@agency.example", fromName: "Agency Support", replyTo: supportReplyAddress(THREAD) });
    expect(toAgency.subject).toBe("New client ticket: #1043 Import fails (Client)");
    expect(toAgency.text).toContain("from Asha <asha@example.com> in Client.");
    expect(toAgency.text).toContain(`https://app.example.com/agency/ag-1/help/clients/${THREAD}`);
  });

  it("the tick sends claimed messages with our Message-ID and records it", async () => {
    const calls: string[] = [];
    let n = 0;
    const run = vi.fn(async () => {
      n += 1;
      if (n === 1) return [{ ...row, kind: "reply" }];
      if (n === 2) return calls.push("recorded") && [];
      return [];
    }) as never;
    const send = vi.fn(async (m: { headers?: Record<string, string> }) => (calls.push(m.headers?.["Message-ID"] ?? ""), "re_1"));
    expect(await runSupportEmails(run, send)).toEqual({ sent: 1, failed: 0 });
    expect(calls).toEqual(["<support.m1@help.example.com>", "recorded"]);
  });

  it("HTML-only replies become plain text without the quoted history", () => {
    expect(htmlToPlain("<div>Thanks &amp; bye<br>Asha</div><blockquote>old</blockquote>")).toBe("Thanks & bye\nAsha");
  });
});

describe("Resend inbound webhook", () => {
  it("checks the signature, fetches the email and records it on its thread", async () => {
    const to = [supportReplyAddress(THREAD)!];
    const body = JSON.stringify({ type: "email.received", data: { email_id: "em_1", to } });
    const run = vi.fn(async () => [{ r: "customer" }]) as never;
    expect(await handleResendInbound(run, body, { ...signed(body), signature: "v1,bad" })).toBe("invalid");
    const f = vi.fn(async () => Response.json({ to, from: "Asha <a@example.com>", text: "Works now\n\nOn Mon, ASR wrote:\n> old", html: null, message_id: "<r@mail>", headers: {} })) as never;
    expect(await handleResendInbound(run, body, signed(body), f)).toBe("customer");
    expect((f as unknown as { mock: { calls: string[][] } }).mock.calls[0]![0]).toBe("https://api.resend.com/emails/receiving/em_1");
    const other = JSON.stringify({ type: "email.received", data: { email_id: "em_2", to: ["someone@help.example.com"] } });
    expect(await handleResendInbound(run, other, signed(other), f)).toBe("not_ours");
    const auto = vi.fn(async () => Response.json({ to, from: "a@example.com", text: "Out of office", headers: { "Auto-Submitted": "auto-replied" } })) as never;
    expect(await handleResendInbound(run, body, signed(body), auto)).toBe("automated");
  });
});
