import { withUser } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { cleanTotpCode, mfaRequired } from "../src";

let t: TestDb;
let withApp: string;
let halfway: string;
let plain: string;

beforeAll(async () => {
  t = await createTestDb();
  withApp = await t.createUser("app@example.com");
  halfway = await t.createUser("halfway@example.com");
  plain = await t.createUser("plain@example.com");
  await t.admin.execute(sql`insert into auth.mfa_factors (user_id, status) values (${withApp}, 'verified'), (${halfway}, 'unverified')`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("two-step sign-in", () => {
  it("asks only people with a confirmed authenticator, about themselves", async () => {
    expect(await withUser(t.admin, { sub: withApp }, (tx) => mfaRequired(tx))).toBe(true);
    expect(await withUser(t.admin, { sub: halfway }, (tx) => mfaRequired(tx))).toBe(false);
    expect(await withUser(t.admin, { sub: plain }, (tx) => mfaRequired(tx))).toBe(false);
  });

  it("cleans codes", () => {
    expect(cleanTotpCode(" 123 456 ")).toBe("123456");
    expect(cleanTotpCode("123-456")).toBe("123456");
    expect(cleanTotpCode("12345")).toBeNull();
    expect(cleanTotpCode("abcdef")).toBeNull();
  });
});
