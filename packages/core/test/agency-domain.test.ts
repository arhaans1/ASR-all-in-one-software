import { agencies, withAnon, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, testPhone, type TestDb } from "../../db/test/helpers";
import {
  acceptInvitation,
  addDomain,
  agencyAppDomain,
  agencyAppOrigin,
  createAgency,
  createSubAccount,
  inviteToAgency,
  removeAgencyAppDomain,
  resolveAppDomain,
  setAgencyAppDomain,
  setAgencyAppDomainStatus,
  updateAgencySettings,
} from "../src";

let t: TestDb;
let owner: string;
let staff: string;
let other: string;
let agencyId: string;
let otherAgency: string;
const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
const anon = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const branding = async (id: string) => (await t.admin.select({ b: agencies.branding }).from(agencies).where(eq(agencies.id, id)))[0]!.b as Record<string, unknown>;

beforeAll(async () => {
  process.env.APP_URL = "https://crm.example.test";
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  other = await t.createUser("other@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Bright Agency", slug: "bright" }));
  otherAgency = await as(other, (tx) => createAgency(tx, { name: "Other", slug: "other" }));
  const { token } = await as(owner, (tx) => inviteToAgency(tx, { agencyId, userId: owner }, { email: "staff@example.com", phone: testPhone(), role: "staff" }));
  await as(staff, (tx) => acceptInvitation(tx, token));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("agency white-label app domain", () => {
  it("owners set it (cleaned up), staff and other agencies can't, and the app's own address is refused", async () => {
    expect(await as(owner, (tx) => setAgencyAppDomain(tx, agencyId, "https://App.BrightAgency.com/login"))).toBe("app.brightagency.com");
    expect(agencyAppDomain(await branding(agencyId))).toEqual({
      hostname: "app.brightagency.com",
      status: "pending",
      detail: null,
      records: [{ type: "CNAME", name: "app", value: "cname.vercel-dns.com" }],
    });
    await expect(as(staff, (tx) => setAgencyAppDomain(tx, agencyId, "x.brightagency.com"))).rejects.toThrow("Only agency owners");
    await expect(as(other, (tx) => setAgencyAppDomain(tx, agencyId, "x.brightagency.com"))).rejects.toThrow("Only agency owners");
    await expect(as(owner, (tx) => setAgencyAppDomain(tx, agencyId, "crm.example.test"))).rejects.toThrow("own address");
    await expect(as(owner, (tx) => setAgencyAppDomain(tx, agencyId, "not a domain"))).rejects.toThrow("doesn't look like a domain");
    // Other branding changes keep it.
    await as(owner, (tx) => updateAgencySettings(tx, agencyId, { name: "Bright Agency", primaryColor: "#0f766e" }));
    expect((await branding(agencyId)).appDomain).toBe("app.brightagency.com");
  });

  it("a hostname belongs to one agency, and is never also a client's page domain", async () => {
    await expect(as(other, (tx) => setAgencyAppDomain(tx, otherAgency, "APP.brightagency.com"))).rejects.toThrow("already in use");
    const sub = await as(other, (tx) => createSubAccount(tx, { agencyId: otherAgency, name: "Clinic" }));
    await expect(as(other, (tx) => addDomain(tx, { agencyId: otherAgency, subAccountId: sub }, "app.brightagency.com"))).rejects.toThrow("already connected");
    await as(other, (tx) => addDomain(tx, { agencyId: otherAgency, subAccountId: sub }, "offers.clinic.com"));
    await expect(as(owner, (tx) => setAgencyAppDomain(tx, agencyId, "offers.clinic.com"))).rejects.toThrow("already in use");
    expect((await branding(agencyId)).appDomain).toBe("app.brightagency.com");
  });

  it("the sign-in page finds the agency's brand by hostname once it's live; links use the domain then too", async () => {
    expect(await anon((tx) => resolveAppDomain(tx, "App.BrightAgency.com:443"))).toBeNull(); // still pending
    expect(await anon((tx) => resolveAppDomain(tx, "unknown.example.com"))).toBeNull();
    expect(agencyAppOrigin(await branding(agencyId))).toBeNull(); // still pending

    await as(owner, (tx) => setAgencyAppDomainStatus(tx, agencyId, "app.brightagency.com", { status: "pending", detail: "Add the TXT record below.", records: [{ type: "TXT", name: "_vercel", value: "vc-domain-verify=abc" }] }));
    expect(agencyAppDomain(await branding(agencyId))!.records).toEqual([
      { type: "CNAME", name: "app", value: "cname.vercel-dns.com" },
      { type: "TXT", name: "_vercel", value: "vc-domain-verify=abc" },
    ]);
    // A stale check for a hostname that's no longer set changes nothing.
    await as(owner, (tx) => setAgencyAppDomainStatus(tx, agencyId, "old.brightagency.com", { status: "active", detail: null, records: [] }));
    expect(agencyAppOrigin(await branding(agencyId))).toBeNull();
    await as(owner, (tx) => setAgencyAppDomainStatus(tx, agencyId, "app.brightagency.com", { status: "active", detail: null, records: [] }));
    expect(agencyAppOrigin(await branding(agencyId))).toBe("https://app.brightagency.com");
    expect(await anon((tx) => resolveAppDomain(tx, "App.BrightAgency.com:443"))).toEqual({ agencyId, name: "Bright Agency", logoUrl: null, primaryColor: "#0f766e" });
  });

  it("removing it frees the hostname", async () => {
    expect(await as(owner, (tx) => removeAgencyAppDomain(tx, agencyId))).toBe("app.brightagency.com");
    const b = await branding(agencyId);
    expect(b.appDomain).toBeUndefined();
    expect(b.appDomainStatus).toBeUndefined();
    expect(b.primaryColor).toBe("#0f766e");
    expect(await anon((tx) => resolveAppDomain(tx, "app.brightagency.com"))).toBeNull();
    expect(await as(other, (tx) => setAgencyAppDomain(tx, otherAgency, "app.brightagency.com"))).toBe("app.brightagency.com");
  });
});
