import { beforeEach, describe, expect, it, vi } from "vitest";

// Screens that only the app showed, as MCP reads, with the core functions replaced: the module and docs.view checks,
// agency invoices for members or the platform owner only, and doc versions as Markdown.
vi.mock("server-only", () => ({}));
const AG = "11111111-2222-4333-8444-555555555555";
const SUB = "33333333-2222-4333-8444-555555555555";
const U1 = "44444444-2222-4333-8444-555555555551";
const INV = "66666666-2222-4333-8444-555555555555";
let owner = false;
let modules = ["payments", "docs", "courses"];
let permissions = ["docs.view"];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getAgencyAccess: async (_tx: unknown, _u: string, id: string) => (id === AG ? { role: "owner" } : null),
    isPlatformOwner: async () => owner,
    getInvoice: async (_tx: unknown, _s: string, id: string) => (id === INV ? { id, number: "INV/1", total: 11800 } : null),
    getCreditNote: async () => null,
    getAgencyInvoice: async (_tx: unknown, id: string, agencyId?: string) => ({ id, number: "ASR/1", agencyId: agencyId ?? null }),
    getDocVersion: async () => ({ id: "v1", revision: 3, title: "Plan", html: "<h1>Plan</h1><p>Hello</p>", label: null, createdAt: new Date("2026-12-01") }),
    getSheetVersion: async () => null,
    accountTimeZone: async () => "Asia/Kolkata",
    webinarWatchReport: async (_tx: unknown, _s: string, id: string, limit: number) => (id === INV ? { watchers: 2, limit } : null),
    listShareLinks: async () => [
      { kind: "form", id: "f1", name: "Contact", path: "/f/f1" },
      { kind: "trigger_link", id: "t1", name: "Offer", path: "/l/plain" },
    ],
    learningOverviewStats: async (_tx: unknown, _s: string, tz: string) => ({ members: 4, tz }),
  };
});

const { readExtraTools } = await import("../src/lib/mcp/tools-read-extras");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: U1,
    origin: "https://crm.example.test",
    audience: async () => ({ links: "https://crm.example.test", pages: null, app: "https://crm.example.test", own: false }),
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "member", modules, features: {}, permissions, scope: { agencyId: AG, subAccountId: SUB, userId: U1 } }),
  };
  readExtraTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

beforeEach(() => {
  owner = false;
  modules = ["payments", "docs", "courses"];
  permissions = ["docs.view"];
});

describe("read extras", () => {
  it("reads one tax invoice, and says so when it isn't there", async () => {
    const t = setup();
    expect(await t("get_tax_invoice")({ invoice_id: INV })).toMatchObject({ number: "INV/1", amountsIn: "paise", url: `https://crm.example.test/s/${SUB}/payments/invoices/${INV}` });
    await expect(t("get_credit_note")({ credit_note_id: INV })).rejects.toThrow(/No credit note/);
  });

  it("needs Payments for invoices", async () => {
    modules = ["docs"];
    await expect(setup()("get_tax_invoice")({ invoice_id: INV })).rejects.toThrow();
  });

  it("shows ASR's invoices to the agency's members, or any to the platform owner", async () => {
    const t = setup();
    expect(await t("get_agency_invoice")({ invoice_id: INV, agency_id: AG })).toMatchObject({ agencyId: AG });
    await expect(t("get_agency_invoice")({ invoice_id: INV, agency_id: SUB })).rejects.toThrow(/not a member/);
    await expect(t("get_agency_invoice")({ invoice_id: INV })).rejects.toThrow(/agency_id/);
    owner = true;
    expect(await t("get_agency_invoice")({ invoice_id: INV })).toMatchObject({ url: `https://crm.example.test/admin/gst/${INV}` });
  });

  it("returns an old doc version as Markdown, for people who can view docs", async () => {
    const t = setup();
    const v = (await t("get_doc_version")({ doc_id: INV, version_id: INV, format: "markdown" })) as { content: string };
    expect(v.content).toContain("# Plan");
    permissions = [];
    await expect(t("get_doc_version")({ doc_id: INV, version_id: INV, format: "markdown" })).rejects.toThrow(/can't open docs/);
  });

  it("reads learning analytics on the account's clock, with Courses or Community", async () => {
    const t = setup();
    expect(await t("get_learning_analytics")({})).toMatchObject({ members: 4, tz: "Asia/Kolkata", timeZone: "Asia/Kolkata" });
    modules = ["payments"];
    await expect(t("get_learning_analytics")({})).rejects.toThrow();
  });

  it("reads a webinar's watch report and refuses an unknown webinar", async () => {
    const t = setup();
    expect(await t("get_webinar_watch_report")({ sub_account_id: SUB, webinar_id: INV, limit: 10 })).toEqual({ watchers: 2, limit: 10 });
    await expect(t("get_webinar_watch_report")({ sub_account_id: SUB, webinar_id: U1, limit: 10 })).rejects.toThrow(/No webinar/);
  });

  it("lists share links as full addresses, signing trigger links for a contact", async () => {
    vi.stubEnv("APP_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    const t = setup();
    const plain = (await t("list_share_links")({ sub_account_id: SUB })) as { kind: string; url: string }[];
    expect(plain.map((l) => l.url)).toEqual(["https://crm.example.test/f/f1", "https://crm.example.test/l/plain"]);
    const signed = (await t("list_share_links")({ sub_account_id: SUB, contact_id: U1 })) as { kind: string; url: string }[];
    expect(signed[0]!.url).toBe("https://crm.example.test/f/f1");
    expect(signed[1]!.url).not.toBe("https://crm.example.test/l/plain");
    expect(signed[1]!.url).toMatch(/^https:\/\/crm\.example\.test\/l\//);
  });
});
