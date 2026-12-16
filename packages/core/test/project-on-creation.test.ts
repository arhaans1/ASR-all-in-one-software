import { projects, subAccounts, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { changeFunnelType, createAgency, createClientAccount, createSubAccount, launchProjectIfNone } from "../src";

// A managed client account gets its project from its funnel type when it's created, or when its funnel type is set
// later (docs/ONBOARDING-REVAMP.md "Project on creation").
let t: TestDb;
let owner: string;
let agencyId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const projectsOf = (sub: string) => t.admin.select({ name: projects.name, status: projects.status, funnelType: projects.funnelType, operatorId: projects.operatorId }).from(projects).where(eq(projects.subAccountId, sub));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "Launch Co", slug: "launch-co" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("project on creation", () => {
  it("a managed client account gets its project from the funnel type, managed by whoever created it", async () => {
    const r = await as((tx) => createClientAccount(tx, { agencyId, userId: owner }, { name: "Clinic", funnelType: "vsl_call" }));
    expect(r).toMatchObject({ status: "created", funnelType: "vsl_call" });
    expect(r.projectId).toBeTruthy();
    expect(await projectsOf(r.subAccountId!)).toEqual([{ name: "VSL Call Booking Funnel", status: "onboarding", funnelType: "vsl_call", operatorId: owner }]);
  });

  it("takes the agency's first funnel type when none is given", async () => {
    const r = await as((tx) => createClientAccount(tx, { agencyId, userId: owner }, { name: "Bakery" }));
    expect(r.funnelType).toBe("free_webinar");
    expect(await projectsOf(r.subAccountId!)).toHaveLength(1);
  });

  it("self-managed accounts get neither a funnel type nor a project; internal ones no project", async () => {
    const self = await as((tx) => createClientAccount(tx, { agencyId, userId: owner }, { name: "Solo", management: "self", funnelType: "vsl_call" }));
    expect(self).toMatchObject({ funnelType: null, projectId: null });
    expect(await projectsOf(self.subAccountId!)).toEqual([]);
    const internal = await as((tx) => createClientAccount(tx, { agencyId, userId: owner }, { name: "Our team", kind: "internal", funnelType: "cam" }));
    expect(internal).toMatchObject({ funnelType: "cam", projectId: null });
    expect(await projectsOf(internal.subAccountId!)).toEqual([]);
  });

  it("setting a funnel type later launches the project once; an account that has one keeps it", async () => {
    const sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Later" }));
    const scope = { agencyId, subAccountId: sub, userId: owner };
    expect(await as((tx) => launchProjectIfNone(tx, scope))).toBeNull(); // no funnel type yet
    await as((tx) => changeFunnelType(tx, scope, "lead_magnet"));
    const id = await as((tx) => launchProjectIfNone(tx, scope));
    expect(id).toBeTruthy();
    await as((tx) => changeFunnelType(tx, scope, "cam"));
    expect(await as((tx) => launchProjectIfNone(tx, scope))).toBeNull();
    expect(await projectsOf(sub)).toEqual([expect.objectContaining({ name: "Lead Magnet Funnel" })]);
  });

  it("is skipped, not refused, for someone who can't add projects there", async () => {
    const sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Nobody's" }));
    await t.admin.update(subAccounts).set({ funnelType: "cam" }).where(eq(subAccounts.id, sub));
    const stranger = await t.createUser("stranger@example.com");
    expect(await withUser(t.admin, { sub: stranger }, (tx) => launchProjectIfNone(tx, { agencyId, subAccountId: sub, userId: stranger }))).toBeNull();
    expect(await projectsOf(sub)).toEqual([]);
  });
});
