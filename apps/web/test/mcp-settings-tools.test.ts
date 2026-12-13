import { beforeEach, describe, expect, it, vi } from "vitest";

// Email signature and agency menu link tools, with the core functions replaced: agency membership checked first,
// create vs update, every client account by default.
vi.mock("server-only", () => ({}));
const AG = "11111111-2222-4333-8444-555555555555";
const OTHER = "22222222-2222-4333-8444-555555555555";
const LINK = "33333333-2222-4333-8444-555555555555";
const SUB = "44444444-2222-4333-8444-555555555555";
const STAFF = "55555555-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
let branding: Record<string, unknown> = {};
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getEmailSignature: async () => "Asha\nSmile Dental",
    saveEmailSignature: async (_tx: unknown, s: string) => (calls.push(["sig", s]), s.trim() || null),
    getAgencyAccess: async (_tx: unknown, _u: string, agencyId: string) =>
      agencyId === AG || agencyId === STAFF ? { role: agencyId === AG ? "owner" : "staff", agency: { id: agencyId, name: "Bright Media", branding } } : null,
    updateAgencySettings: async (_tx: unknown, _a: string, input: { name: string; primaryColor: string }) => {
      calls.push(["agency", input]);
      branding = { ...branding, primaryColor: input.primaryColor };
    },
    updateOnboardingSettings: async (_tx: unknown, _a: string, input: { metaBusinessId: string; welcomeVideoUrl: string }) => {
      calls.push(["onboarding", input]);
      branding = { ...branding, metaBusinessId: input.metaBusinessId || undefined, welcomeVideoUrl: input.welcomeVideoUrl || undefined };
    },
    listMenuLinks: async () => [{ id: LINK, label: "Help", url: "https://help.test", openIn: "new_tab", subAccountIds: null, position: 0 }],
    createMenuLink: async (_tx: unknown, agencyId: string, input: unknown) => (calls.push(["create", agencyId, input]), "new-link"),
    updateMenuLink: async (_tx: unknown, agencyId: string, id: string, input: unknown) => void calls.push(["update", agencyId, id, input]),
    moveMenuLink: async (_tx: unknown, _a: string, id: string, dir: string) => void calls.push(["move", id, dir]),
    deleteMenuLink: async (_tx: unknown, _a: string, id: string) => void calls.push(["delete", id]),
    setAgencyLogo: async (_tx: unknown, _a: string, url: string | null, variant: string) => {
      calls.push(["logo", variant, url]);
      branding = { ...branding, [variant === "dark" ? "logoUrlDark" : "logoUrl"]: url ?? undefined };
      return null;
    },
  };
});

const { settingsTools } = await import("../src/lib/mcp/tools-settings");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = { userId: "u", origin: "https://crm.example.test", as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}), account: async (sub?: string) => {
      if (sub !== SUB) throw new Error("You don't have access to that client account.");
      return { scope: { agencyId: AG, subAccountId: SUB, userId: "u" } };
    } };
  settingsTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP settings tools", () => {
  beforeEach(() => {
    calls.length = 0;
    branding = { primaryColor: "#0f766e", metaBusinessId: "510878439923195" };
  });

  it("reads and sets the person's email signature", async () => {
    expect(await setup()("get_email_signature")({})).toEqual({ signature: "Asha\nSmile Dental", url: "https://crm.example.test/account/email" });
    expect(await setup()("set_email_signature")({ signature: "" })).toEqual({ signature: null });
    expect(calls).toEqual([["sig", ""]]);
  });

  it("lists, adds, changes, moves and deletes menu links for agency members only", async () => {
    expect(await setup()("list_menu_links")({ agency_id: AG })).toMatchObject({ links: [{ id: LINK }], limit: 20 });
    await expect(setup()("list_menu_links")({ agency_id: OTHER })).rejects.toThrow(/not a member/);
    expect(await setup()("save_menu_link")({ agency_id: AG, label: "Report", url: "https://r.test/{{account.id}}", open_in: "embed" })).toMatchObject({ id: "new-link" });
    await setup()("save_menu_link")({ agency_id: AG, link_id: LINK, label: "Help", url: "https://help.test", open_in: "new_tab", sub_account_ids: [SUB] });
    await setup()("move_menu_link")({ agency_id: AG, link_id: LINK, direction: "up" });
    await setup()("delete_menu_link")({ agency_id: AG, link_id: LINK });
    expect(calls).toEqual([
      ["create", AG, { label: "Report", url: "https://r.test/{{account.id}}", openIn: "embed", subAccountIds: null }],
      ["update", AG, LINK, { label: "Help", url: "https://help.test", openIn: "new_tab", subAccountIds: [SUB] }],
      ["move", LINK, "up"],
      ["delete", LINK],
    ]);
  });

  it("menu link tools also take a client account's sub_account_id and use its agency", async () => {
    expect(await setup()("list_menu_links")({ sub_account_id: SUB })).toMatchObject({ links: [{ id: LINK }], url: `https://crm.example.test/agency/${AG}/settings` });
    await setup()("delete_menu_link")({ sub_account_id: SUB, link_id: LINK });
    expect(calls).toEqual([["delete", LINK]]);
    await expect(setup()("list_menu_links")({ sub_account_id: OTHER })).rejects.toThrow(/access to that client account/);
    await expect(setup()("list_menu_links")({})).rejects.toThrow(/access to that client account/);
  });

  it("reads and changes the agency's settings, keeping what isn't passed", async () => {
    expect(await setup()("get_agency_settings")({ agency_id: AG })).toEqual({
      name: "Bright Media",
      primaryColor: "#0f766e",
      logoUrl: null,
      logoUrlDark: null,
      emailLogo: { lightMode: null, gmailDarkMode: null, appleMailDarkMode: null },
      metaBusinessId: "510878439923195",
      welcomeVideoUrl: null,
      metaInstructions: null,
      metaVideoUrl: null,
      url: `https://crm.example.test/agency/${AG}/settings`,
    });
    const out = await setup()("update_agency_settings")({ agency_id: AG, welcome_video_url: "https://loom.test/v" });
    expect(calls).toEqual([["onboarding", { metaBusinessId: "510878439923195", welcomeVideoUrl: "https://loom.test/v" }]]);
    expect(out).toMatchObject({ welcomeVideoUrl: "https://loom.test/v", primaryColor: "#0f766e" });
    await setup()("update_agency_settings")({ agency_id: AG, primary_color: "#1d4ed8", meta_business_id: "" });
    expect(calls.slice(1)).toEqual([
      ["agency", { name: "Bright Media", primaryColor: "#1d4ed8" }],
      ["onboarding", { metaBusinessId: "", welcomeVideoUrl: "https://loom.test/v" }],
    ]);
    // The Meta step's instructions and video go through only when passed.
    await setup()("update_agency_settings")({ agency_id: AG, meta_instructions: "Add both pages.", meta_video_url: "https://loom.test/meta" });
    expect(calls.at(-1)).toEqual(["onboarding", { metaBusinessId: "", welcomeVideoUrl: "https://loom.test/v", metaInstructions: "Add both pages.", metaVideoUrl: "https://loom.test/meta" }]);
    await expect(setup()("update_agency_settings")({ agency_id: STAFF, name: "New" })).rejects.toThrow(/Only agency owners/);
    await expect(setup()("get_agency_settings")({ agency_id: OTHER })).rejects.toThrow(/not a member/);
  });

  it("sets and removes the agency's logo and dark-mode logo (owners only)", async () => {
    const out = await setup()("set_agency_logo")({ agency_id: AG, variant: "dark", url: "https://cdn.test/logo-dark.png" });
    expect(calls).toEqual([["logo", "dark", "https://cdn.test/logo-dark.png"]]);
    expect(out).toMatchObject({ logoUrl: null, logoUrlDark: "https://cdn.test/logo-dark.png" });
    expect(await setup()("set_agency_logo")({ agency_id: AG, variant: "dark", url: null })).toMatchObject({ logoUrlDark: null });
    await expect(setup()("set_agency_logo")({ agency_id: STAFF, variant: "light", url: null })).rejects.toThrow(/Only agency owners/);
  });
});
