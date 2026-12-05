import { withUser, type UserTx } from "@asr/db";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { canSendEmail, createAgency, createSubAccount, setEmailProvider } from "../src";

let t: TestDb;
let owner: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const SES = { AWS_SES_ACCESS_KEY_ID: "AKIATEST", AWS_SES_SECRET_ACCESS_KEY: "secret", AWS_SES_CONFIGURATION_SET: "asr-test" };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterEach(() => {
  for (const k of Object.keys(SES)) delete process.env[k];
});

afterAll(async () => {
  await t?.cleanup();
});

describe("canSendEmail (Conversations' Send as → Email)", () => {
  it("built-in email needs no channel, only the service set up; the client's own SMTP needs its channel", async () => {
    expect(await as((tx) => canSendEmail(tx, subAccountId))).toBe(false);
    Object.assign(process.env, SES);
    expect(await as((tx) => canSendEmail(tx, subAccountId))).toBe(true);
    await as((tx) => setEmailProvider(tx, subAccountId, "custom_smtp"));
    expect(await as((tx) => canSendEmail(tx, subAccountId))).toBe(false);
    expect(await as((tx) => canSendEmail(tx, subAccountId, [{ kind: "email" }]))).toBe(true);
  });

  it("is false for someone who can't read the account's email settings", async () => {
    const stranger = await t.createUser("stranger@example.com");
    Object.assign(process.env, SES);
    expect(await withUser(t.admin, { sub: stranger }, (tx) => canSendEmail(tx, subAccountId))).toBe(false);
  });
});
