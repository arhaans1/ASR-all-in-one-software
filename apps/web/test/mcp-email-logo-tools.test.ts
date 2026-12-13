import { describe, expect, it, vi } from "vitest";

// set_email_logo / get_brand_kit with the core functions replaced: which logo variant is written, and the reply.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://proj.supabase.co";
const LOGO = "https://proj.supabase.co/storage/v1/object/public/branding/a/s/logo-1.png";
const kit: Record<string, unknown> = { logoUrl: LOGO, logoUrlDark: null, colors: [], font: "sans", tagline: null, voice: null, privacyUrl: null, termsUrl: null, businessName: null };
const saved: unknown[] = [];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    setSubAccountLogo: async (_tx: unknown, scope: { subAccountId: string }, url: string | null, variant: string) => {
      calls.push([scope.subAccountId, variant, url]);
      kit[variant === "dark" ? "logoUrlDark" : "logoUrl"] = url;
      return null;
    },
    getAccountBrandKit: async () => ({ ...kit }),
    saveBrandKit: async (_tx: unknown, _scope: unknown, input: Record<string, unknown>) => {
      saved.push(input);
      for (const k of ["privacyUrl", "termsUrl", "businessName"]) if (input[k] !== undefined) kit[k] = input[k];
    },
  };
});

const { pageTools } = await import("../src/lib/mcp/tools-pages");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", modules: [], features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  pageTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP email logo tools", () => {
  it("sets and removes the dark-mode logo, leaving the normal logo", async () => {
    const badge = "https://crm.example.test/api/email/logo?p=branding%2Fa%2Fs%2Flogo-1.png&v=1";
    expect(await setup()("set_email_logo")({ sub_account_id: SUB, variant: "dark", url: "https://cdn.test/logo-dark.png" })).toEqual({
      logoUrl: LOGO,
      logoUrlDark: "https://cdn.test/logo-dark.png",
      emailLogo: { lightMode: badge, gmailDarkMode: badge, appleMailDarkMode: "https://cdn.test/logo-dark.png" },
      settingsUrl: `https://crm.example.test/s/${SUB}/profile`,
    });
    // Without its own dark-mode logo, mail apps in dark mode get the automatic copy.
    expect(await setup()("set_email_logo")({ sub_account_id: SUB, variant: "dark", url: null })).toMatchObject({
      logoUrl: LOGO,
      logoUrlDark: null,
      emailLogo: { appleMailDarkMode: "https://crm.example.test/api/email/logo?p=branding%2Fa%2Fs%2Flogo-1.png&t=dark&v=1" },
    });
    expect(calls).toEqual([[SUB, "dark", "https://cdn.test/logo-dark.png"], [SUB, "dark", null]]);
  });

  it("update_brand_kit sets the portal's privacy and terms links, leaving out what isn't given", async () => {
    expect(await setup()("update_brand_kit")({ sub_account_id: SUB, privacy_url: "https://smile.example/privacy" })).toMatchObject({
      privacyUrl: "https://smile.example/privacy",
      termsUrl: null,
    });
    expect(saved.at(-1)).toMatchObject({ privacyUrl: "https://smile.example/privacy" });
    expect(saved.at(-1)).not.toHaveProperty("termsUrl");
  });

  it("update_brand_kit sets and clears the business name the student portal shows", async () => {
    expect(await setup()("update_brand_kit")({ sub_account_id: SUB, business_name: "Smile Dental Studio" })).toMatchObject({
      businessName: "Smile Dental Studio",
    });
    expect(saved.at(-1)).toMatchObject({ businessName: "Smile Dental Studio" });
    expect(saved.at(-1)).not.toHaveProperty("privacyUrl");
    expect(await setup()("update_brand_kit")({ sub_account_id: SUB, business_name: null })).toMatchObject({ businessName: null });
  });
});
