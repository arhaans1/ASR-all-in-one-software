import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { agencySlugCandidates, createAgency } from "../src";

let t: TestDb;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const slugOf = async (id: string) => (await t.admin.$client`select slug from agencies where id = ${id}`)[0]!.slug as string;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t?.cleanup();
});

describe("agency sign-up", () => {
  it("makes a URL name from the agency name, adding a number when another agency has it", async () => {
    const a = await t.createUser("a@example.com");
    const b = await t.createUser("b@example.com");
    const c = await t.createUser("c@example.com");
    const first = await as(a, (tx) => createAgency(tx, { name: "Sunrise Agency" }));
    const second = await as(b, (tx) => createAgency(tx, { name: "Sunrise  Agency!" }));
    expect(await slugOf(first)).toBe("sunrise-agency");
    expect(await slugOf(second)).toBe("sunrise-agency-2");
    // A URL name the person typed must be free: no number is added to it.
    await expect(as(c, (tx) => createAgency(tx, { name: "Other", slug: "sunrise-agency" }))).rejects.toThrow("That agency URL name is taken");
  });

  it("short or non-Latin names still get a valid URL name", () => {
    expect(agencySlugCandidates("AB")[0]).toBe("agency-ab");
    expect(agencySlugCandidates("सूर्योदय")[0]).toBe("agency");
    expect(agencySlugCandidates("x".repeat(80))[0]).toHaveLength(44);
    for (const s of agencySlugCandidates("Sunrise Agency")) expect(s).toMatch(/^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/);
  });
});
