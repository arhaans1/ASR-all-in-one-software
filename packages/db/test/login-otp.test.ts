import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService, withUser, type UserTx } from "../src/client";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Sign-in codes by email and WhatsApp (1479, docs/ARCHITECTURE.md "Sign-in codes"): server-only rights, the limits
 * (one a minute, 5 per 15 minutes per address, 20 per 15 minutes per IP), the same answer with or without an account,
 * 10-minute expiry, single use, 5 wrong tries, and saving a sign-in WhatsApp number only through a code sent to it.
 */
let t: TestDb;
const u = {} as Record<"asha" | "ravi", string>;

const hex = (s: string) => createHash("sha256").update(s).digest("hex");
const salt = (n: number) => hex(`salt-${n}`).slice(0, 32);
let n = 0;
type Issue = { status: string; otp_id: string | null; user_id: string | null; wait_seconds: number };
const issue = (channel: string, purpose: string, identifier: string, opts: { code?: string; ip?: string | null; user?: string | null } = {}) =>
  withService(t.admin, async (tx) => {
    const s = salt(++n);
    const [r] = await tx.execute<Issue>(
      sql`select * from app.login_otp_issue(${channel}, ${purpose}, ${identifier}, ${opts.ip === undefined ? hex("1.2.3.4") : opts.ip}, ${hex(`${s}:${opts.code ?? "123456"}`)}, ${s}, ${opts.user ?? null}::uuid)`,
    );
    return r!;
  });
type Verify = { status: string; user_id: string | null; email: string | null; attempts_left: number };
const verify = (channel: string, purpose: string, identifier: string, code: string, user: string | null = null) =>
  withService(t.admin, async (tx) => {
    const [p] = await tx.execute<{ otp_id: string; salt: string }>(sql`select * from app.login_otp_pending(${channel}, ${purpose}, ${identifier})`);
    if (!p) return { status: "none", user_id: null, email: null, attempts_left: 0 } as Verify;
    const [r] = await tx.execute<Verify>(sql`select * from app.login_otp_verify(${p.otp_id}::uuid, ${hex(`${p.salt}:${code}`)}, ${user}::uuid)`);
    return r!;
  });
/** Moves an address's codes back in time (instead of waiting). */
const age = (identifier: string, by: string) => t.admin.execute(sql`update login_otps set created_at = created_at - ${by}::interval where identifier = ${identifier}`);
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
/** Expects a query to fail with Postgres's message (drizzle wraps it as the error's cause). */
const fails = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (err: unknown) => err as { message?: string; cause?: { message?: string } });
  expect(e, "expected the query to fail").not.toBeNull();
  expect(`${e!.message} ${e!.cause?.message ?? ""}`).toMatch(re);
};

beforeAll(async () => {
  t = await createTestDb();
  u.asha = await t.createUser("Asha@Example.com");
  u.ravi = await t.createUser("ravi@example.com");
}, 120_000);
afterAll(async () => {
  await t?.cleanup();
});

describe("sign-in codes", () => {
  it("are server-only: anon and authenticated can't read the codes or call the functions", async () => {
    const [grants] = await t.admin.execute<Record<string, boolean>>(sql`
      select has_table_privilege('anon', 'public.login_otps', 'SELECT') as anon_select,
        has_table_privilege('authenticated', 'public.login_otps', 'SELECT') as auth_select,
        has_table_privilege('authenticated', 'public.login_phones', 'INSERT') as phone_insert,
        has_table_privilege('authenticated', 'public.login_phones', 'UPDATE') as phone_update,
        has_function_privilege('anon', 'app.login_otp_issue(text, text, text, text, text, text, uuid)', 'EXECUTE') as anon_issue,
        has_function_privilege('authenticated', 'app.login_otp_verify(uuid, text, uuid)', 'EXECUTE') as auth_verify,
        has_function_privilege('authenticated', 'app.login_otp_pending(text, text, text)', 'EXECUTE') as auth_pending,
        has_function_privilege('app_service', 'app.login_otp_issue(text, text, text, text, text, text, uuid)', 'EXECUTE') as service_issue`);
    expect(grants).toEqual({ anon_select: false, auth_select: false, phone_insert: false, phone_update: false, anon_issue: false, auth_verify: false, auth_pending: false, service_issue: true });
    await fails(withAnon(t.admin, (tx) => tx.execute(sql`select * from app.login_otp_pending('email', 'login', 'x@example.com')`)), /permission denied/);
    await fails(as(u.asha, (tx) => tx.execute(sql`select count(*) from login_otps`)), /permission denied/);
  });

  it("signs in with the right code once, case-insensitively for the email, and gives the account's email", async () => {
    const sent = await issue("email", "login", "  ASHA@example.COM ", { code: "424242" });
    expect(sent).toMatchObject({ status: "sent", user_id: u.asha, wait_seconds: 0 });
    // Only the HMAC and salt are stored, never the code.
    const [row] = await t.admin.execute<{ identifier: string; code_hash: string; expires_in: number }>(
      sql`select identifier, code_hash, extract(epoch from expires_at - created_at)::int as expires_in from login_otps where id = ${sent.otp_id}`,
    );
    expect(row).toMatchObject({ identifier: "asha@example.com", expires_in: 600 });
    expect(row!.code_hash).not.toContain("424242");

    expect(await verify("email", "login", "asha@example.com", "111111")).toMatchObject({ status: "wrong", attempts_left: 4 });
    expect(await verify("email", "login", "asha@example.com", "424242")).toEqual({ status: "ok", user_id: u.asha, email: "Asha@Example.com", attempts_left: 0 });
    // Single use.
    expect(await verify("email", "login", "asha@example.com", "424242")).toMatchObject({ status: "none" });
  });

  it("answers the same for an address with no account, sends to nobody, and no code ever matches", async () => {
    const sent = await issue("email", "login", "nobody@example.com", { code: "999999" });
    expect(sent).toMatchObject({ status: "sent", user_id: null });
    expect(await verify("email", "login", "nobody@example.com", "999999")).toMatchObject({ status: "wrong", user_id: null, attempts_left: 4 });
    // The limits apply the same way.
    expect((await issue("email", "login", "nobody@example.com")).status).toBe("cooldown");
  });

  it("waits a minute between codes, allows 5 in 15 minutes per address, and only the newest code works", async () => {
    const id = "ravi@example.com";
    expect((await issue("email", "login", id, { code: "000001" })).status).toBe("sent");
    const wait = await issue("email", "login", id);
    expect(wait.status).toBe("cooldown");
    expect(wait.wait_seconds).toBeGreaterThan(50);
    expect(wait.wait_seconds).toBeLessThanOrEqual(60);
    for (let i = 2; i <= 5; i++) {
      await age(id, "61 seconds");
      expect((await issue("email", "login", id, { code: `00000${i}` })).status).toBe("sent");
    }
    // The first code was replaced by the later ones.
    expect(await verify("email", "login", id, "000001")).toMatchObject({ status: "wrong" });
    await age(id, "61 seconds");
    const limited = await issue("email", "login", id);
    expect(limited.status).toBe("rate_limited");
    expect(limited.wait_seconds).toBeGreaterThan(0);
    // Once the oldest is past 15 minutes, a new one can go.
    await age(id, "15 minutes");
    expect((await issue("email", "login", id, { code: "777777" })).status).toBe("sent");
    expect(await verify("email", "login", id, "777777")).toMatchObject({ status: "ok", user_id: u.ravi });
  });

  it("limits one IP to 20 codes in 15 minutes across addresses", async () => {
    const ip = hex("9.9.9.9");
    for (let i = 0; i < 20; i++) expect((await issue("email", "login", `ip-${i}@example.com`, { ip })).status).toBe("sent");
    expect((await issue("email", "login", "ip-20@example.com", { ip })).status).toBe("rate_limited");
    // Another IP isn't affected.
    expect((await issue("email", "login", "ip-20@example.com", { ip: hex("8.8.8.8") })).status).toBe("sent");
  });

  it("locks a code after 5 wrong tries, even when the sixth is right", async () => {
    await age("asha@example.com", "2 minutes");
    await issue("email", "login", "asha@example.com", { code: "135790" });
    for (let left = 4; left >= 1; left--) expect(await verify("email", "login", "asha@example.com", "000000")).toMatchObject({ status: "wrong", attempts_left: left });
    expect(await verify("email", "login", "asha@example.com", "000000")).toMatchObject({ status: "locked", attempts_left: 0 });
    expect(await verify("email", "login", "asha@example.com", "135790")).toMatchObject({ status: "none" });
  });

  it("refuses an expired code", async () => {
    await age("asha@example.com", "2 minutes");
    const sent = await issue("email", "login", "asha@example.com", { code: "246810" });
    await t.admin.execute(sql`update login_otps set expires_at = now() - interval '1 second' where id = ${sent.otp_id}`);
    expect(await verify("email", "login", "asha@example.com", "246810")).toMatchObject({ status: "expired" });
    expect(await verify("email", "login", "asha@example.com", "246810")).toMatchObject({ status: "none" });
  });

  it("refuses malformed input", async () => {
    await fails(issue("sms", "login", "+919800000000"), /bad channel/);
    await fails(issue("whatsapp", "login", "98000 00000"), /bad phone/);
    await fails(issue("email", "login", "not-an-email"), /bad email/);
    await fails(issue("whatsapp", "verify_phone", "+919800000000"), /needs a person/);
  });
});

describe("sign-in WhatsApp number", () => {
  const phone = "+919812345678";
  const mine = (userId: string) => as(userId, async (tx) => [...(await tx.execute<{ phone: string }>(sql`select phone from login_phones`))]);

  it("is saved only after the code sent to it, for that person only, then signs them in by WhatsApp", async () => {
    // Before it's verified, a WhatsApp code goes to nobody.
    expect(await issue("whatsapp", "login", phone)).toMatchObject({ status: "sent", user_id: null });
    await age(phone, "2 minutes");

    expect(await issue("whatsapp", "verify_phone", phone, { user: u.asha, code: "112233" })).toMatchObject({ status: "sent", user_id: u.asha });
    // Someone else can't use Asha's code to claim it.
    expect(await verify("whatsapp", "verify_phone", phone, "112233", u.ravi)).toMatchObject({ status: "invalid" });
    expect(await verify("whatsapp", "verify_phone", phone, "112233", u.asha)).toMatchObject({ status: "ok", user_id: u.asha });
    expect(await mine(u.asha)).toEqual([{ phone }]);
    // Others can't see it.
    expect(await mine(u.ravi)).toEqual([]);

    await age(phone, "2 minutes");
    expect(await issue("whatsapp", "login", phone, { code: "445566" })).toMatchObject({ status: "sent", user_id: u.asha });
    expect(await verify("whatsapp", "login", phone, "445566")).toMatchObject({ status: "ok", user_id: u.asha, email: "Asha@Example.com" });
  });

  it("is one person's: another person is told it's taken", async () => {
    await age(phone, "2 minutes");
    expect(await issue("whatsapp", "verify_phone", phone, { user: u.ravi })).toMatchObject({ status: "taken" });
  });

  it("can be removed by the person, not changed directly", async () => {
    await fails(as(u.asha, (tx) => tx.execute(sql`update login_phones set phone = '+919800000001'`)), /permission denied/);
    expect(await as(u.ravi, async (tx) => (await tx.execute<{ v: boolean }>(sql`select app.remove_my_login_phone() as v`))[0]!.v)).toBe(false);
    expect(await as(u.asha, async (tx) => (await tx.execute<{ v: boolean }>(sql`select app.remove_my_login_phone() as v`))[0]!.v)).toBe(true);
    expect(await mine(u.asha)).toEqual([]);
  });
});
