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
type Invite = { kind: string; token: string };
const issue = (
  channel: string,
  purpose: string,
  identifier: string,
  opts: { code?: string; ip?: string | null; user?: string | null; invite?: Invite } = {},
) =>
  withService(t.admin, async (tx) => {
    const s = salt(++n);
    const [r] = await tx.execute<Issue>(
      sql`select * from app.login_otp_issue(${channel}, ${purpose}, ${identifier}, ${opts.ip === undefined ? hex("1.2.3.4") : opts.ip}, ${hex(`${s}:${opts.code ?? "123456"}`)}, ${s}, ${opts.user ?? null}::uuid, ${opts.invite?.kind ?? null}, ${opts.invite?.token ?? null})`,
    );
    return r!;
  });
type Verify = { status: string; user_id: string | null; email: string | null; attempts_left: number };
const verify = (channel: string, purpose: string, identifier: string, code: string, user: string | null = null, invite?: Invite) =>
  withService(t.admin, async (tx) => {
    const [p] = await tx.execute<{ otp_id: string; salt: string }>(sql`select * from app.login_otp_pending(${channel}, ${purpose}, ${identifier})`);
    if (!p) return { status: "none", user_id: null, email: null, attempts_left: 0 } as Verify;
    const [r] = await tx.execute<Verify>(
      sql`select * from app.login_otp_verify(${p.otp_id}::uuid, ${hex(`${p.salt}:${code}`)}, ${user}::uuid, ${invite?.kind ?? null}, ${invite?.token ?? null})`,
    );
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
        has_function_privilege('anon', 'app.login_otp_issue(text, text, text, text, text, text, uuid, text, text)', 'EXECUTE') as anon_issue,
        has_function_privilege('authenticated', 'app.login_otp_verify(uuid, text, uuid, text, text)', 'EXECUTE') as auth_verify,
        has_function_privilege('authenticated', 'app.login_otp_pending(text, text, text)', 'EXECUTE') as auth_pending,
        has_function_privilege('app_service', 'app.login_otp_issue(text, text, text, text, text, text, uuid, text, text)', 'EXECUTE') as service_issue,
        has_function_privilege('anon', 'app.login_invitation(text, text)', 'EXECUTE') as anon_invitation,
        has_function_privilege('authenticated', 'app.login_invitation(text, text)', 'EXECUTE') as auth_invitation,
        has_function_privilege('app_service', 'app.login_invitation(text, text)', 'EXECUTE') as service_invitation`);
    expect(grants).toEqual({ anon_select: false, auth_select: false, phone_insert: false, phone_update: false, anon_issue: false, auth_verify: false, auth_pending: false, service_issue: true, anon_invitation: false, auth_invitation: false, service_invitation: true });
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

describe("invitation codes on /login", () => {
  const token = (s: string) => `${s}-${"x".repeat(30)}`;
  const tokenHash = (s: string) => hex(s);
  let agencyId: string;
  const invited = (kind: string, tok: string) =>
    withService(t.admin, async (tx) => [...(await tx.execute<{ kind: string; email: string; place: string | null }>(sql`select * from app.login_invitation(${kind}, ${tok})`))]);

  beforeAll(async () => {
    agencyId = await as(u.asha, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Invite Agency', 'invite-agency') as id`))[0]!.id);
    const add = (tok: string, email: string, extra: { expires?: string; accepted?: boolean; revoked?: boolean } = {}) =>
      t.admin.execute(sql`insert into invitations (agency_id, email, agency_role, token_hash, expires_at, accepted_at, revoked_at)
        values (${agencyId}, ${email}, 'staff', ${tokenHash(tok)}, now() + ${extra.expires ?? "7 days"}::interval,
          ${extra.accepted ? sql`now()` : sql`null`}, ${extra.revoked ? sql`now()` : sql`null`})`);
    await add(token("new"), "New.Person@Example.com");
    await add(token("old"), "old@example.com", { expires: "-1 day" });
    await add(token("used"), "used@example.com", { accepted: true });
    await add(token("gone"), "gone@example.com", { revoked: true });
    await add(token("ravi"), "ravi@example.com");
    await add(token("later"), "later@example.com");
    await t.admin.execute(sql`insert into platform_admin_invites (email, token_hash, expires_at) values ('boss@example.com', ${tokenHash(token("boss"))}, now() + interval '7 days')`);
  });

  it("finds only pending invitations, of the right kind, with the invited email in lower case", async () => {
    expect(await invited("team", token("new"))).toEqual([{ kind: "team", email: "new.person@example.com", place: "Invite Agency" }]);
    expect(await invited("super_admin", token("boss"))).toEqual([{ kind: "super_admin", email: "boss@example.com", place: null }]);
    expect(await invited("super_admin", token("new"))).toEqual([]);
    expect(await invited("team", token("boss"))).toEqual([]);
    for (const tok of [token("old"), token("used"), token("gone"), token("nope"), "short", "bad token with spaces and more than twenty"]) {
      expect(await invited("team", tok)).toEqual([]);
    }
  });

  it("gives a code to the invited email even without an account, and only to that email", async () => {
    const invite = { kind: "team", token: token("new") };
    await fails(issue("email", "invite", "someone.else@example.com", { invite }), /no pending invitation/);
    await fails(issue("email", "invite", "new.person@example.com", { invite: { kind: "team", token: token("old") } }), /no pending invitation/);
    await fails(issue("email", "invite", "new.person@example.com"), /no pending invitation/);
    await fails(issue("whatsapp", "invite", "+919812345670", { invite }), /no pending invitation/);
    // The same as for a plain sign-in: no account, and still recorded.
    expect(await issue("email", "invite", " New.Person@example.com ", { invite, code: "778899" })).toMatchObject({ status: "sent", user_id: null });
    expect(await verify("email", "invite", "new.person@example.com", "000000", null, invite)).toMatchObject({ status: "wrong", attempts_left: 4 });
    expect(await verify("email", "invite", "new.person@example.com", "778899", null, invite)).toEqual({
      status: "ok",
      user_id: null,
      email: "new.person@example.com",
      attempts_left: 0,
    });
    // Single use.
    expect(await verify("email", "invite", "new.person@example.com", "778899", null, invite)).toMatchObject({ status: "none" });
  });

  it("gives the account's id when the invited email already has one", async () => {
    const invite = { kind: "team", token: token("ravi") };
    await age("ravi@example.com", "20 minutes");
    expect(await issue("email", "invite", "ravi@example.com", { invite, code: "121212" })).toMatchObject({ status: "sent", user_id: u.ravi });
    expect(await verify("email", "invite", "ravi@example.com", "121212", null, invite)).toMatchObject({ status: "ok", user_id: u.ravi, email: "ravi@example.com" });
  });

  it("stops working once the invitation is used or cancelled, or with another invitation's link", async () => {
    const invite = { kind: "team", token: token("later") };
    expect(await issue("email", "invite", "later@example.com", { invite, code: "343434" })).toMatchObject({ status: "sent" });
    expect(await verify("email", "invite", "later@example.com", "343434", null, { kind: "team", token: token("new") })).toMatchObject({ status: "invalid" });
    await t.admin.execute(sql`update invitations set revoked_at = now() where token_hash = ${tokenHash(token("later"))}`);
    expect(await verify("email", "invite", "later@example.com", "343434", null, invite)).toMatchObject({ status: "invalid" });
  });

  it("works for super admin invitations too", async () => {
    const invite = { kind: "super_admin", token: token("boss") };
    expect(await issue("email", "invite", "boss@example.com", { invite, code: "565656" })).toMatchObject({ status: "sent", user_id: null });
    expect(await verify("email", "invite", "boss@example.com", "565656", null, invite)).toMatchObject({ status: "ok", user_id: null, email: "boss@example.com" });
  });

  it("leaves plain sign-in codes as they were: no account, no sign-in", async () => {
    expect(await issue("email", "login", "stranger@example.com", { code: "909090" })).toMatchObject({ status: "sent", user_id: null });
    expect(await verify("email", "login", "stranger@example.com", "909090")).toMatchObject({ status: "wrong" });
  });
});

describe("phone numbers on invitations (1527)", () => {
  const token = (s: string) => `${s}-${"y".repeat(30)}`;
  let agencyId: string;
  /** Asha (the agency's owner) invites someone; resolves to nothing, or fails with the database's message. */
  const invite = (tok: string, email: string, phone: string | null, by = u.asha) =>
    as(by, (tx) => tx.execute(sql`insert into invitations (agency_id, email, phone, agency_role, token_hash, invited_by, expires_at) values (${agencyId}, ${email}, ${phone}, 'staff', ${hex(token(tok))}, ${by}, now() + interval '7 days')`));
  const invitedPhone = async (tok: string) => (await t.admin.execute<{ phone: string | null }>(sql`select phone from invitations where token_hash = ${hex(token(tok))}`))[0]!.phone;
  const accept = (user: string, tok: string) => as(user, (tx) => tx.execute(sql`select app.accept_invitation(${token(tok)})`));
  const phoneOf = async (user: string) => (await t.admin.execute<{ phone: string }>(sql`select phone from login_phones where user_id = ${user}`))[0]?.phone ?? null;
  const profilePhone = async (user: string) => (await t.admin.execute<{ phone: string | null }>(sql`select prefs ->> 'phone' as phone from user_preferences where user_id = ${user}`))[0]?.phone ?? null;
  const signInPhone = (user: string, kind: string, tok: string) =>
    as(user, async (tx) => (await tx.execute<{ v: string | null }>(sql`select app.invitation_sign_in_phone(${kind}, ${token(tok)}) as v`))[0]!.v);

  beforeAll(async () => {
    agencyId = await as(u.asha, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Phone Agency', 'phone-agency') as id`))[0]!.id);
    await t.admin.execute(sql`delete from login_phones`);
  });

  it("keeps the helpers on the server", async () => {
    for (const q of [
      sql`select app.login_phone_taken('+919800000001', 'x@example.com')`,
      sql`select app.invitation_phone_conflict('+919800000001', 'x@example.com')`,
      sql`select app.checkout_invitation_phone('+919800000001', 'x@example.com')`,
      sql`select app.save_login_phone(${u.ravi}::uuid, '+919800000001')`,
      sql`select app.save_invited_login_phone('team', 'x')`,
      sql`select app.save_signup_login_phone(${u.ravi}::uuid, '+919800000001')`,
    ]) {
      await fails(as(u.ravi, (tx) => tx.execute(q)), /permission denied/);
      await fails(withAnon(t.admin, (tx) => tx.execute(q)), /permission denied/);
    }
    await fails(withAnon(t.admin, (tx) => tx.execute(sql`select app.invitation_sign_in_phone('team', 'x')`)), /permission denied/);
    await fails(withAnon(t.admin, (tx) => tx.execute(sql`select app.onboard_client(${agencyId}::uuid, 'X Co', null, 'client', null, null, null, null, null, null)`)), /permission denied/);
  });

  it("only takes E.164 numbers, and none is still fine for the app deployed before this", async () => {
    await fails(invite("bad", "bad@example.com", "98000 00001"), /invitations_phone_check/);
    await invite("none", "none@example.com", null);
  });

  it("accepting saves the number as their sign-in number and their profile's phone, and a WhatsApp code then signs them in", async () => {
    await invite("meera", "meera@example.com", "+919800000011");
    const meera = await t.createUser("Meera@Example.com");
    // They see the number first; nobody else does.
    expect(await signInPhone(meera, "team", "meera")).toBe("+919800000011");
    expect(await signInPhone(u.ravi, "team", "meera")).toBeNull();
    expect(await phoneOf(meera)).toBeNull();
    await accept(meera, "meera");
    expect(await phoneOf(meera)).toBe("+919800000011");
    expect(await profilePhone(meera)).toBe("+919800000011");
    expect(await issue("whatsapp", "login", "+919800000011", { code: "121212", ip: null })).toMatchObject({ status: "sent", user_id: meera });
    expect(await verify("whatsapp", "login", "+919800000011", "121212")).toMatchObject({ status: "ok", user_id: meera });
  });

  it("leaves off a number another account signs in with (1534), but takes the invited person's own", async () => {
    await invite("clash", "someone@example.com", "+919800000011");
    expect(await invitedPhone("clash")).toBeNull();
    await invite("own", "MEERA@example.com", "+919800000011");
  });

  it("keeps a number on one open invitation, of either kind, until that one is used, cancelled or expired", async () => {
    await invite("first", "first@example.com", "+919800000012");
    await invite("second-early", "second@example.com", "+919800000012");
    expect(await invitedPhone("second-early")).toBeNull();
    // The same person invited again keeps their number.
    await invite("again", "First@example.com", "+919800000012");
    await fails(t.admin.execute(sql`insert into platform_admin_invites (email, phone, token_hash, expires_at) values ('second@example.com', '+919800000012', 'h1', now() + interval '1 day')`), /already on another pending invitation/);
    await t.admin.execute(sql`update invitations set revoked_at = now() where token_hash = ${hex(token("first"))}`);
    await t.admin.execute(sql`update invitations set expires_at = now() - interval '1 minute' where token_hash = ${hex(token("again"))}`);
    await invite("second", "second@example.com", "+919800000012");
    // Renewing the expired one would put the number on two invitations.
    await fails(t.admin.execute(sql`update invitations set expires_at = now() + interval '7 days' where token_hash = ${hex(token("again"))}`), /already on another pending invitation/);
    // A new link for one that's still open keeps its phone.
    await t.admin.execute(sql`update invitations set token_hash = ${hex(token("second-new"))}, expires_at = now() + interval '7 days' where token_hash = ${hex(token("second"))}`);
    const [r] = await t.admin.execute<{ phone: string }>(sql`select phone from invitations where token_hash = ${hex(token("second-new"))}`);
    expect(r!.phone).toBe("+919800000012");
  });

  it("two people can't be given one number at the same moment", async () => {
    await Promise.all([invite("race-a", "race-a@example.com", "+919800000013"), invite("race-b", "race-b@example.com", "+919800000013")]);
    expect([await invitedPhone("race-a"), await invitedPhone("race-b")].filter(Boolean)).toEqual(["+919800000013"]);
  });

  it("never replaces a sign-in number or a profile phone they already have", async () => {
    const kiran = await t.createUser("kiran@example.com");
    await t.admin.execute(sql`insert into login_phones (user_id, phone) values (${kiran}, '+919800000021')`);
    await t.admin.execute(sql`insert into user_preferences (user_id, prefs) values (${kiran}, '{"phone": "+91 98000 00022", "theme": "dark"}')`);
    await invite("kiran", "kiran@example.com", "+919800000023");
    expect(await signInPhone(kiran, "team", "kiran")).toBeNull();
    await accept(kiran, "kiran");
    expect(await phoneOf(kiran)).toBe("+919800000021");
    expect(await profilePhone(kiran)).toBe("+91 98000 00022");
  });

  it("accepting still works when someone else verified the number meanwhile", async () => {
    await invite("late", "late@example.com", "+919800000031");
    await t.admin.execute(sql`insert into login_phones (user_id, phone) values (${u.ravi}, '+919800000031')`);
    const late = await t.createUser("late@example.com");
    expect(await signInPhone(late, "team", "late")).toBeNull();
    await accept(late, "late");
    expect(await phoneOf(late)).toBeNull();
    expect(await phoneOf(u.ravi)).toBe("+919800000031");
  });

  it("the server saves it as soon as it makes the invited account, only while the invitation is open", async () => {
    const save = (kind: string, tok: string) => withService(t.admin, (tx) => tx.execute(sql`select app.save_invited_login_phone(${kind}, ${token(tok)})`));
    await invite("made", "made@example.com", "+919800000041");
    await save("team", "made"); // no account yet: nothing to save
    const made = await t.createUser("made@example.com");
    await save("super_admin", "made"); // the wrong kind of link
    expect(await phoneOf(made)).toBeNull();
    await save("team", "made");
    expect(await phoneOf(made)).toBe("+919800000041");

    await invite("cancelled", "cancelled@example.com", "+919800000042");
    await t.admin.execute(sql`update invitations set revoked_at = now() where token_hash = ${hex(token("cancelled"))}`);
    const cancelled = await t.createUser("cancelled@example.com");
    await save("team", "cancelled");
    expect(await phoneOf(cancelled)).toBeNull();
  });

  it("saves a signup's number, and tells whose number it is", async () => {
    const taken = (phone: string, email: string) => withService(t.admin, async (tx) => (await tx.execute<{ v: boolean }>(sql`select app.login_phone_taken(${phone}, ${email}) as v`))[0]!.v);
    const signup = await t.createUser("signup@example.com");
    expect(await taken("+919800000051", "signup@example.com")).toBe(false);
    await withService(t.admin, (tx) => tx.execute(sql`select app.save_signup_login_phone(${signup}::uuid, '+919800000051')`));
    expect(await phoneOf(signup)).toBe("+919800000051");
    expect(await taken("+919800000051", " SignUp@Example.com")).toBe(false);
    expect(await taken("+919800000051", "other@example.com")).toBe(true);
  });

  it("the new-account function wants the owner's email and phone together", async () => {
    const onboard = (email: string | null, phone: string | null) =>
      as(u.asha, (tx) => tx.execute(sql`select app.onboard_client(${agencyId}::uuid, 'Owned Co', null, 'client', null, null, ${email}, null, ${email ? hex(`onb-${email}`) : null}, ${phone})`));
    await fails(onboard("owned@example.com", null), /both the owner's email and phone/);
    await fails(onboard(null, "+919800000061"), /both the owner's email and phone/);
    await fails(onboard("owned@example.com", "98000"), /country code/);
    await onboard("owned@example.com", "+919800000061");
    const [r] = await t.admin.execute<{ phone: string }>(sql`select phone from invitations where email = 'owned@example.com'`);
    expect(r!.phone).toBe("+919800000061");
  });
});
