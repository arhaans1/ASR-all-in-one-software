import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createMemberPortal, createSubAccount, openTeamPortal, openTeamPortalHome, setPortalSlug, UserFacingError } from "../src";

// "Open member portal" (docs/COURSES.md "Team in the portal"): the person's own portal contact and the portal's address
// name in one round trip.
let t: TestDb;
let owner: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(sub: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("openTeamPortalHome", () => {
  it("gives the person's own portal contact, the same one each time, and no address name until there is one", async () => {
    const first = await as(owner, (tx) => openTeamPortalHome(tx, subAccountId));
    expect(first).toEqual({ contactId: expect.any(String), slug: null });
    expect(await as(owner, (tx) => openTeamPortal(tx, subAccountId))).toBe(first.contactId);
    await as(owner, (tx) => setPortalSlug(tx, { agencyId, subAccountId }, "lets-conceive"));
    expect(await as(owner, (tx) => openTeamPortalHome(tx, subAccountId))).toEqual({ contactId: first.contactId, slug: "lets-conceive" });
  });

  it("with a second community that has its own address name, still the first community's (one row, no error)", async () => {
    const vip = await as(owner, (tx) => createMemberPortal(tx, { agencyId, subAccountId, userId: owner }, "VIP"));
    await as(owner, (tx) => setPortalSlug(tx, { agencyId, subAccountId, portalId: vip.id }, "lets-conceive-vip"));
    expect((await as(owner, (tx) => openTeamPortalHome(tx, subAccountId))).slug).toBe("lets-conceive");
  });

  it("refuses someone without Courses or Community there", async () => {
    await expect(as(stranger, (tx) => openTeamPortalHome(tx, subAccountId))).rejects.toBeInstanceOf(UserFacingError);
  });
});
