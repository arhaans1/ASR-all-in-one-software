import { agencies, agencyMembers, platformAdmins, supportGrants, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { contrastWithWhite, createAgency, resolveBranding, setAgencyLogo, updateAgencySettings } from "../src";

let t: TestDb;
let owner: string;
let staff: string;
let admin: string;
let agencyId: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const branding = async () => (await t.admin.select().from(agencies).where(eq(agencies.id, agencyId)))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  admin = await t.createUser("admin@example.com");
  await t.admin.insert(platformAdmins).values({ userId: admin });
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: staff, role: "staff" });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("agency settings", () => {
  it("owners can rename and recolour; other branding is kept", async () => {
    await as(owner, (tx) => setAgencyLogo(tx, agencyId, "https://x.supabase.co/storage/v1/object/public/branding/a/logo.png"));
    await as(owner, (tx) => updateAgencySettings(tx, agencyId, { name: "ASR Media Pro", primaryColor: "#7C3AED" }));
    const a = await branding();
    expect(a.name).toBe("ASR Media Pro");
    expect(a.branding).toEqual({ primaryColor: "#7c3aed", logoUrl: "https://x.supabase.co/storage/v1/object/public/branding/a/logo.png" });
  });

  it("removing the logo returns the old URL so the file can be deleted", async () => {
    const old = await as(owner, (tx) => setAgencyLogo(tx, agencyId, null));
    expect(old).toContain("logo.png");
    expect((await branding()).branding).toEqual({ primaryColor: "#7c3aed" });
  });

  it("the dark-mode logo is kept apart from the normal logo, and removed on its own", async () => {
    await as(owner, (tx) => setAgencyLogo(tx, agencyId, "https://x.supabase.co/storage/v1/object/public/branding/a/logo.png"));
    expect(await as(owner, (tx) => setAgencyLogo(tx, agencyId, "https://x.supabase.co/storage/v1/object/public/branding/a/logo-dark.png", "dark"))).toBeNull();
    expect((await branding()).branding).toMatchObject({ logoUrl: expect.stringContaining("/logo.png"), logoUrlDark: expect.stringContaining("/logo-dark.png") });
    expect(await as(owner, (tx) => setAgencyLogo(tx, agencyId, null, "dark"))).toContain("logo-dark.png");
    expect((await branding()).branding).toEqual({ primaryColor: "#7c3aed", logoUrl: "https://x.supabase.co/storage/v1/object/public/branding/a/logo.png" });
    await as(owner, (tx) => setAgencyLogo(tx, agencyId, null));
  });

  it("staff can't change settings; super admin can, with the agency's support grant", async () => {
    await expect(as(staff, (tx) => updateAgencySettings(tx, agencyId, { name: "Hacked", primaryColor: "#000000" }))).rejects.toThrow(
      "Only agency owners",
    );
    await expect(as(admin, (tx) => updateAgencySettings(tx, agencyId, { name: "ASR Media Pro", primaryColor: "#0f766e" }))).rejects.toThrow();
    await t.admin.insert(supportGrants).values({ agencyId, platformUserId: admin, expiresAt: new Date(Date.now() + 3_600_000) });
    await as(admin, (tx) => updateAgencySettings(tx, agencyId, { name: "ASR Media Pro", primaryColor: "#0f766e" }));
    expect((await branding()).branding).toMatchObject({ primaryColor: "#0f766e" });
  });

  it("rejects colours that make white button text unreadable, and bad input", async () => {
    await expect(as(owner, (tx) => updateAgencySettings(tx, agencyId, { name: "ASR", primaryColor: "#fde047" }))).rejects.toThrow(
      "too light",
    );
    await expect(as(owner, (tx) => updateAgencySettings(tx, agencyId, { name: "ASR", primaryColor: "red" }))).rejects.toThrow();
    await expect(as(owner, (tx) => setAgencyLogo(tx, agencyId, "javascript:alert(1)"))).rejects.toThrow();
  });

  it("contrast and branding helpers", () => {
    expect(contrastWithWhite("#ffffff")).toBeCloseTo(1, 5);
    expect(contrastWithWhite("#000000")).toBeCloseTo(21, 0);
    expect(contrastWithWhite("#2563eb")).toBeGreaterThan(4.5);
    expect(resolveBranding({ primaryColor: "url(evil)", logoUrl: "javascript:x", logoUrlDark: "javascript:x" })).toEqual({ primaryColor: null, logoUrl: null, logoUrlDark: null });
  });
});
