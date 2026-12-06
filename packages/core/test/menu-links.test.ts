import { agencyMembers, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createMenuLink,
  createSubAccount,
  deleteMenuLink,
  getMenuLinkForAccount,
  getSubAccountAccess,
  listMenuLinks,
  menuLinkUrl,
  moveMenuLink,
  updateMenuLink,
} from "../src";

/** Custom menu links (docs/HIERARCHY.md "Custom menu links"). */
let t: TestDb;
const u = {} as Record<"owner" | "staff" | "clientA" | "clientB" | "otherOwner", string>;
let agencyId: string;
let otherAgency: string;
let subA: string;
let subB: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);
const labels = async (userId: string, sub: string) => (await as(userId, (tx) => getSubAccountAccess(tx, userId, sub)))!.menuLinks.map((l) => l.label);
const link = (over: Partial<Parameters<typeof createMenuLink>[2]> = {}) => ({ label: "Report", url: "https://reports.example.com/r", openIn: "new_tab" as const, subAccountIds: null, ...over });

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "clientA", "clientB", "otherOwner"] as const) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-links" }));
  subA = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  subB = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  otherAgency = await as(u.otherOwner, (tx) => createAgency(tx, { name: "Other", slug: "other-links" }));
  otherSub = await as(u.otherOwner, (tx) => createSubAccount(tx, { agencyId: otherAgency, name: "Elsewhere" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values([
    { agencyId, subAccountId: subA, userId: u.clientA, role: "admin" },
    { agencyId, subAccountId: subB, userId: u.clientB, role: "user", modules: ["contacts"] },
  ]);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("custom menu links", () => {
  it("the agency owner adds links for all accounts or chosen ones; each account's people see only theirs, in order", async () => {
    await as(u.owner, (tx) => createMenuLink(tx, agencyId, link({ label: "Help desk", url: "https://help.example.com" })));
    const forA = await as(u.owner, (tx) => createMenuLink(tx, agencyId, link({ label: "Dental report", url: "https://lookerstudio.example.com/r?account={{account.id}}", openIn: "embed", subAccountIds: [subA] })));
    await as(u.owner, (tx) => createMenuLink(tx, agencyId, link({ label: "Gym report", subAccountIds: [subB] })));

    expect(await labels(u.clientA, subA)).toEqual(["Help desk", "Dental report"]);
    expect(await labels(u.clientB, subB)).toEqual(["Help desk", "Gym report"]);
    // The agency team sees each account's menu as its people do, and every link in Settings.
    expect(await labels(u.staff, subB)).toEqual(["Help desk", "Gym report"]);
    expect((await as(u.staff, (tx) => listMenuLinks(tx, agencyId))).map((l) => l.label)).toEqual(["Help desk", "Dental report", "Gym report"]);

    // A client never reads another client's link, even by asking for every row.
    const rows = await as(u.clientB, (tx) => tx.execute<{ label: string }>(sql`select label from public.agency_menu_links order by position`));
    expect(rows.map((r) => r.label)).toEqual(["Help desk", "Gym report"]);
    expect(await as(u.clientB, (tx) => getMenuLinkForAccount(tx, subB, forA))).toBeNull();
    expect(await as(u.clientB, (tx) => getMenuLinkForAccount(tx, subA, forA))).toBeNull();
    expect(await as(u.clientA, (tx) => getMenuLinkForAccount(tx, subA, forA))).toMatchObject({ label: "Dental report", openIn: "embed" });
    // Nor does another agency.
    expect(await as(u.otherOwner, (tx) => listMenuLinks(tx, agencyId))).toEqual([]);

    await as(u.owner, (tx) => moveMenuLink(tx, agencyId, forA, "up"));
    expect(await labels(u.clientA, subA)).toEqual(["Dental report", "Help desk"]);
  });

  it("only the owner changes them, and only with this agency's client accounts", async () => {
    const [first] = await as(u.owner, (tx) => listMenuLinks(tx, agencyId));
    expect(await errorOf(as(u.staff, (tx) => createMenuLink(tx, agencyId, link())))).toBe("Only agency owners can change menu links.");
    expect(await errorOf(as(u.clientA, (tx) => createMenuLink(tx, agencyId, link())))).toBe("Only agency owners can change menu links.");
    expect(await errorOf(as(u.staff, (tx) => updateMenuLink(tx, agencyId, first!.id, link({ label: "Hacked" }))))).toBe("Only agency owners can change menu links.");
    expect(await errorOf(as(u.clientA, (tx) => deleteMenuLink(tx, agencyId, first!.id)))).toBe("Only agency owners can change menu links.");
    expect(await errorOf(as(u.owner, (tx) => createMenuLink(tx, agencyId, link({ subAccountIds: [otherSub] }))))).toBe("Pick client accounts of this agency.");
    expect(await errorOf(as(u.otherOwner, (tx) => updateMenuLink(tx, otherAgency, first!.id, link())))).toBe("Only agency owners can change menu links.");
    // Moving a link to another agency isn't possible either.
    expect(await as(u.otherOwner, (tx) => tx.execute(sql`update public.agency_menu_links set agency_id = ${otherAgency} where id = ${first!.id} returning id`))).toHaveLength(0);
    expect(await errorOf(as(u.owner, (tx) => tx.execute(sql`update public.agency_menu_links set agency_id = ${otherAgency} where id = ${first!.id}`)))).not.toBeNull();

    expect(await errorOf(as(u.owner, (tx) => createMenuLink(tx, agencyId, link({ url: "http://insecure.example.com" }))))).toContain("https://");
    expect(await errorOf(as(u.owner, (tx) => createMenuLink(tx, agencyId, link({ url: "javascript:alert(1)" }))))).toContain("https://");
    expect(await errorOf(as(u.owner, (tx) => createMenuLink(tx, agencyId, link({ subAccountIds: [] }))))).toContain("Pick at least one");

    await as(u.owner, (tx) => updateMenuLink(tx, agencyId, first!.id, link({ label: "Dental dashboard", subAccountIds: [subA, subB] })));
    expect(await labels(u.clientB, subB)).toContain("Dental dashboard");
    await as(u.owner, (tx) => deleteMenuLink(tx, agencyId, first!.id));
    expect(await labels(u.clientB, subB)).not.toContain("Dental dashboard");
  });

  it("fills in the account's id and name", () => {
    expect(menuLinkUrl("https://x.test/r?id={{account.id}}&n={{ account.name }}", { id: "abc", name: "Smile & Co" })).toBe("https://x.test/r?id=abc&n=Smile%20%26%20Co");
  });
});
