import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencySectionAccess } from "@asr/core/agency-sections";

// Agency sections (docs/HIERARCHY.md "Agency sections"): someone whose role doesn't open a section gets the agency's
// "You don't have access" page on its address, a refusal from its server actions and its MCP tools, and owners and
// admins keep everything. Database side: packages/core/test/agency-sections.test.ts.

const AGENCY = "11111111-1111-4111-8111-111111111111";
let access: (AgencySectionAccess & { roleName?: string | null }) | null = null;

vi.mock("server-only", () => ({}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  notFound: () => {
    throw new Error("NOT FOUND");
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getClaims: async () => ({ data: { claims: { sub: "u-staff", aal: "aal2", session_id: "s" } } }) } }),
}));
vi.mock("@asr/db", () => ({ getDatabase: () => ({}), withUser: (_db: unknown, c: { sub: string }, fn: (tx: unknown) => unknown) => fn(c) }));
vi.mock("@asr/core/two-factor", () => ({ mfaRequired: async () => false }));
vi.mock("@asr/core", async () => {
  const sections = await vi.importActual<typeof import("@asr/core/agency-sections")>("@asr/core/agency-sections");
  class UserFacingError extends Error {}
  return { ...sections, UserFacingError, getAgencyAccess: async () => access, getAgencyHubAccess: async () => access };
});

const { requireAgencySection, assertAgencySection } = await import("../src/lib/session");
const { AGENCY_TOOL_SECTIONS, AGENCY_TOOLS_UNGATED, AGENCY_OR_CLIENT_TOOLS, assertToolSection } = await import("../src/lib/mcp/agency-sections");
const { NO_AGENCY_SECTION, firstAgencySection } = await import("@asr/core/agency-sections");
const { PERMISSIONS, SYSTEM_ROLES } = await import("@asr/core/permissions-catalog");

const sectionKeys = PERMISSIONS.filter((p) => p.key.startsWith("agency_sections.")).map((p) => p.key);
const roleKeys = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions.filter((k) => k.startsWith("agency_sections."));

/** The custom role from the spec: Client accounts, My board, Projects, Team chat and Meta Ads. */
const LIMITED: AgencySectionAccess = {
  role: "staff",
  permissions: ["sub_accounts.view", ...["clients", "board", "projects", "chat", "meta_ads"].map((s) => `agency_sections.${s}`)],
};
const ADMIN: AgencySectionAccess = { role: "staff", permissions: [...SYSTEM_ROLES.find((r) => r.key === "agency_admin")!.permissions] };
const OWNER: AgencySectionAccess = { role: "owner", permissions: [...SYSTEM_ROLES.find((r) => r.key === "agency_owner")!.permissions] };

const page = (section: Parameters<typeof requireAgencySection>[1]) =>
  requireAgencySection(AGENCY, section).then(() => "OK", (e: Error) => e.message);
const action = (section: Parameters<typeof assertAgencySection>[1]) =>
  assertAgencySection(AGENCY, section).then(() => "OK", (e: Error) => e.message);

const HIDDEN = ["plans", "templates", "client_delivery", "prospecting", "reports", "revenue", "activity", "team", "roles", "client_tickets", "support_access", "help", "ai_settings", "ai_skills", "ai_spend", "usage", "settings", "email", "google_ads", "whatsapp_otp", "ai_lead_check"] as const;
const SHOWN = ["clients", "board", "projects", "chat", "meta_ads"] as const;

describe("seeded section keys", () => {
  it("owner and admin get every section; the built-in staff and manager get My board, Projects and Team chat", () => {
    expect(sectionKeys).toHaveLength(20);
    expect(roleKeys("agency_owner").sort()).toEqual([...sectionKeys].sort());
    expect(roleKeys("agency_admin").sort()).toEqual([...sectionKeys].sort());
    for (const r of ["agency_manager", "agency_staff"]) expect(roleKeys(r).sort()).toEqual(["agency_sections.board", "agency_sections.chat", "agency_sections.projects"]);
  });
});

describe("pages and server actions of a section (requireAgencySection / assertAgencySection)", () => {
  beforeEach(() => {
    access = LIMITED;
  });

  it("a limited role opens its sections and gets the no-access page on every other one", async () => {
    for (const s of SHOWN) expect(await page(s)).toBe("OK");
    for (const s of HIDDEN) expect(await page(s)).toBe(`REDIRECT /agency/${AGENCY}/no-access`);
  });

  it("its server actions refuse the hidden sections with a message", async () => {
    for (const s of SHOWN) expect(await action(s)).toBe("OK");
    for (const s of HIDDEN) expect(await action(s)).toBe(NO_AGENCY_SECTION);
    // Any of several will do (pausing a client is on Client accounts and on Plans & features).
    expect(await action(["clients", "plans"])).toBe("OK");
  });

  it("owners and admins are unchanged: every section, and Agency settings and Email sending stay owner-only", async () => {
    access = OWNER;
    for (const s of [...SHOWN, ...HIDDEN]) expect(await page(s)).toBe("OK");
    access = ADMIN;
    for (const s of [...SHOWN, ...HIDDEN].filter((s) => s !== "settings" && s !== "email")) expect(await page(s)).toBe("OK");
    expect(await action("settings")).toBe(NO_AGENCY_SECTION);
    expect(await action("email")).toBe(NO_AGENCY_SECTION);
  });

  it("people who aren't on the agency's team still get a 404", async () => {
    access = null;
    expect(await page("board")).toBe("NOT FOUND");
  });

  it("the agency home sends someone without the Client accounts list to their first section", () => {
    expect(firstAgencySection(LIMITED)).toBe("");
    expect(firstAgencySection({ role: "staff", permissions: ["agency_sections.board", "agency_sections.chat"] })).toBe("/board");
    expect(firstAgencySection({ role: "staff", permissions: [] })).toBeNull();
  });
});

describe("every agency page, route and action file checks its section", () => {
  const ROOT = join(__dirname, "../src/app/agency/[agencyId]");
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
  const rel = (p: string) => relative(ROOT, p).split(sep).join("/");
  const all = walk(ROOT);

  it("pages call requireAgencySection (the home page and the no-access page check their own way)", () => {
    const pages = all.filter((p) => p.endsWith("page.tsx"));
    const exempt = new Set(["page.tsx", "no-access/page.tsx", "snapshots/page.tsx"]);
    const missing = pages.filter((p) => !exempt.has(rel(p)) && !readFileSync(p, "utf8").includes("requireAgencySection("));
    expect(missing.map(rel)).toEqual([]);
    expect(readFileSync(join(ROOT, "page.tsx"), "utf8")).toContain(`canSeeAgencySection(ctx, "clients")`);
  });

  it("route handlers check canSeeAgencySection and action files assertAgencySection", () => {
    for (const p of all.filter((p) => p.endsWith("route.ts"))) expect(readFileSync(p, "utf8"), rel(p)).toContain("canSeeAgencySection(");
    for (const p of all.filter((p) => /actions\.ts$/.test(p))) {
      const text = readFileSync(p, "utf8");
      expect(text.includes("assertAgencySection(") || text.includes("requireOwner("), rel(p)).toBe(true);
    }
  });
});

describe("MCP tools of a section", () => {
  const MCP = join(__dirname, "../src/lib/mcp");

  it("every tool that takes agency_id is mapped to a section or listed as keeping its own check", () => {
    const missing: string[] = [];
    for (const f of readdirSync(MCP).filter((f) => /^tools-.*\.ts$/.test(f))) {
      const text = readFileSync(join(MCP, f), "utf8");
      const starts = [...text.matchAll(/\btool\(\s*"([a-z_0-9]+)"/g)];
      starts.forEach((m, i) => {
        const body = text.slice(m.index! + m[0].length, starts[i + 1]?.index ?? text.length);
        const input = body.split("async (")[0]!;
        if (!/agency_id|agencyArg/.test(input)) return;
        if (!(m[1]! in AGENCY_TOOL_SECTIONS) && !AGENCY_TOOLS_UNGATED.has(m[1]!)) missing.push(`${f} ${m[1]}`);
      });
    }
    expect(missing).toEqual([]);
    expect(readFileSync(join(MCP, "index.ts"), "utf8")).toContain("assertToolSection(ctx.as, ctx.userId, name, args)");
  });

  const as = <T,>(fn: (tx: never) => Promise<T>) => fn(undefined as never);
  const call = (name: string, args: unknown) => assertToolSection(as, "u-staff", name, args).then(() => "OK", (e: Error) => e.message);

  it("a limited role can't call the tools of hidden sections, and can call its own", async () => {
    access = LIMITED;
    for (const name of ["get_agency_report", "list_agency_roles", "invite_agency_member", "get_agency_usage", "list_client_plans", "get_activity_log", "get_ai_spend", "list_templates"]) {
      expect(await call(name, { agency_id: AGENCY }), name).toBe(NO_AGENCY_SECTION);
    }
    for (const name of ["list_agency_clients", "get_team_board", "list_team_chats", "list_team_notes", "get_meta_agency_summary"]) {
      expect(await call(name, { agency_id: AGENCY }), name).toBe("OK");
    }
  });

  it("agency-or-client tools with a client account aren't agency sections; owners and admins pass", async () => {
    access = LIMITED;
    expect(await call("list_support_tickets", { agency_id: AGENCY })).toBe(NO_AGENCY_SECTION);
    expect(AGENCY_OR_CLIENT_TOOLS.has("list_support_tickets")).toBe(true);
    expect(await call("list_support_tickets", { agency_id: AGENCY, sub_account_id: "s1" })).toBe("OK");
    for (const a of [OWNER, ADMIN]) {
      access = a;
      for (const name of Object.keys(AGENCY_TOOL_SECTIONS)) expect(await call(name, { agency_id: AGENCY }), name).toBe("OK");
    }
  });

  it("someone not on the agency's team is left to the tool's own check", async () => {
    access = null;
    expect(await call("get_agency_report", { agency_id: AGENCY })).toBe("OK");
  });
});
