import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService, withUser, type UserTx } from "../src/client";
import { createTestDb, type TestDb } from "./helpers";

/**
 * People added to a team without accepting (1534, docs/ARCHITECTURE.md "Adding people"): who may activate an invitation,
 * what it gives, that it never touches someone already on the team, and when the typed phone signs them in.
 */
let t: TestDb;
const u = {} as Record<"owner" | "clientAdmin" | "rival" | "stranger", string>;
let agencyId: string;
let rivalAgency: string;
let sub: string;
let rivalSub: string;

const hex = (s: string) => createHash("sha256").update(s).digest("hex");
const token = (s: string) => `${s}-${"z".repeat(30)}`;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const fails = async (p: Promise<unknown>, re: RegExp) => {
  const e = await p.then(() => null, (err: unknown) => err as { message?: string; cause?: { message?: string } });
  expect(e, "expected the query to fail").not.toBeNull();
  expect(`${e!.message} ${e!.cause?.message ?? ""}`).toMatch(re);
};

const inviteAgency = (tok: string, email: string, role: "owner" | "staff" = "staff", by = u.owner, agency = agencyId, phone: string | null = null) =>
  as(by, (tx) => tx.execute(sql`insert into invitations (agency_id, email, phone, agency_role, token_hash, invited_by, expires_at) values (${agency}, ${email}, ${phone}, ${role}, ${hex(token(tok))}, ${by}, now() + interval '7 days')`));
const inviteSub = (tok: string, email: string, role: "admin" | "user" = "user", by = u.owner, place = { agency: agencyId, sub }) =>
  as(by, (tx) =>
    tx.execute(sql`insert into invitations (agency_id, sub_account_id, email, sub_account_role, modules, token_hash, invited_by, expires_at)
      values (${place.agency}, ${place.sub}, ${email}, ${role}, ${role === "user" ? sql`'{contacts}'` : sql`'{}'`}, ${hex(token(tok))}, ${by}, now() + interval '7 days')`),
  );
const activate = (by: string, tok: string) => as(by, async (tx) => (await tx.execute<{ r: string }>(sql`select app.activate_invitation(${token(tok)}) as r`))[0]!.r);
const finish = (tok: string, name: string | null, phone: string | null) =>
  withService(t.admin, async (tx) => (await tx.execute<{ r: string }>(sql`select app.finish_added_user(${token(tok)}, ${name}, ${phone}) as r`))[0]!.r);
const one = async <T extends Record<string, unknown>>(q: ReturnType<typeof sql>) => (await t.admin.execute<T>(q))[0];
const loginPhone = async (id: string) => (await one<{ phone: string }>(sql`select phone from login_phones where user_id = ${id}`))?.phone ?? null;
const profile = async (id: string) =>
  (await one<{ name: string | null; phone: string | null }>(sql`select p.full_name as name, up.prefs ->> 'phone' as phone from profiles p left join user_preferences up on up.user_id = p.id where p.id = ${id}`))!;
const signedIn = (id: string) => t.admin.execute(sql`update auth.users set last_sign_in_at = now() where id = ${id}`);

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "clientAdmin", "rival", "stranger"] as const) {
    u[k] = await t.createUser(`${k.toLowerCase()}@example.com`);
    await signedIn(u[k]);
  }
  const make = (by: string, slug: string) => as(by, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency(${slug}, ${slug}) as id`))[0]!.id);
  agencyId = await make(u.owner, "home-agency");
  rivalAgency = await make(u.rival, "rival-agency");
  const account = (by: string, agency: string, name: string) =>
    as(by, async (tx) => (await tx.execute<{ id: string }>(sql`insert into sub_accounts (agency_id, name) values (${agency}, ${name}) returning id`))[0]!.id);
  sub = await account(u.owner, agencyId, "Clinic");
  rivalSub = await account(u.rival, rivalAgency, "Rival Clinic");
  await t.admin.execute(sql`insert into sub_account_members (sub_account_id, agency_id, user_id, role) values (${sub}, ${agencyId}, ${u.clientAdmin}, 'admin')`);
}, 120_000);
afterAll(async () => {
  await t?.cleanup();
});

describe("app.activate_invitation", () => {
  it("puts a new account on the agency's team at once, recorded as the inviter's doing", async () => {
    await inviteAgency("staff", "New.Staff@example.com");
    expect(await activate(u.owner, "staff")).toBe("no_account"); // nothing done, still open
    const id = await t.createUser("new.staff@example.com");
    expect(await activate(u.owner, "staff")).toBe("active");
    expect(await one(sql`select role from agency_members where agency_id = ${agencyId} and user_id = ${id}`)).toEqual({ role: "staff" });
    expect(await one(sql`select accepted_by, accepted_at is not null as used from invitations where token_hash = ${hex(token("staff"))}`)).toEqual({ accepted_by: id, used: true });
    expect(await one(sql`select actor_user_id from audit_log where entity_type = 'agency_members' and agency_id = ${agencyId} order by created_at desc limit 1`)).toEqual({ actor_user_id: u.owner });
  });

  it("lets a client account's own admin add someone, with the modules picked", async () => {
    const id = await t.createUser("helper@example.com");
    await inviteSub("helper", "helper@example.com", "user", u.clientAdmin);
    expect(await activate(u.clientAdmin, "helper")).toBe("active");
    expect(await one(sql`select role, modules from sub_account_members where sub_account_id = ${sub} and user_id = ${id}`)).toEqual({ role: "user", modules: ["contacts"] });
    expect(await one(sql`select count(*)::int as n from memberships where user_id = ${id} and status = 'active'`)).toEqual({ n: 1 });
  });

  it("works only for the person who made it, and only right after", async () => {
    await t.createUser("target@example.com");
    await inviteSub("target", "target@example.com");
    await fails(activate(u.clientAdmin, "target"), /not allowed/);
    await fails(activate(u.rival, "target"), /not allowed/);
    await fails(activate(u.owner, "nothing-like-it"), /not allowed/);
    await t.admin.execute(sql`update invitations set created_at = now() - interval '16 minutes' where token_hash = ${hex(token("target"))}`);
    await fails(activate(u.owner, "target"), /not allowed/);
    await t.admin.execute(sql`update invitations set created_at = now(), revoked_at = now() where token_hash = ${hex(token("target"))}`);
    await fails(activate(u.owner, "target"), /not allowed/);
  });

  it("still can't be used to invite where you have no rights", async () => {
    await fails(inviteAgency("cross", "x@example.com", "owner", u.rival, agencyId), /row-level security/);
    await fails(inviteSub("cross-sub", "x@example.com", "admin", u.rival), /row-level security/);
    await fails(inviteAgency("up", "x@example.com", "owner", u.clientAdmin), /row-level security/);
  });

  it("never changes someone already on the team, nor takes a member portal's login", async () => {
    await inviteAgency("demote", "owner@example.com", "staff");
    expect(await activate(u.owner, "demote")).toBe("already");
    expect(await one(sql`select role from agency_members where agency_id = ${agencyId} and user_id = ${u.owner}`)).toEqual({ role: "owner" });
    const member = await t.createUser("member@example.com");
    await t.admin.execute(sql`update profiles set kind = 'student' where id = ${member}`);
    await inviteAgency("portal", "member@example.com");
    expect(await activate(u.owner, "portal")).toBe("not_staff");
    expect(await one(sql`select 1 as x from agency_members where user_id = ${member}`)).toBeUndefined();
  });

  it("uses up the person's older open invitations to the same team, not to others", async () => {
    await inviteSub("old", "again@example.com");
    await inviteAgency("other-team", "again@example.com");
    const id = await t.createUser("again@example.com");
    await inviteSub("new", "Again@example.com");
    expect(await activate(u.owner, "new")).toBe("active");
    expect(await one(sql`select accepted_by from invitations where token_hash = ${hex(token("old"))}`)).toEqual({ accepted_by: id });
    expect(await one(sql`select accepted_at from invitations where token_hash = ${hex(token("other-team"))}`)).toEqual({ accepted_at: null });
    // The other one still works the old way.
    await as(id, (tx) => tx.execute(sql`select app.accept_invitation(${token("other-team")})`));
    expect(await one(sql`select role from agency_members where agency_id = ${agencyId} and user_id = ${id}`)).toEqual({ role: "staff" });
  });
});

describe("app.finish_added_user", () => {
  const add = async (tok: string, email: string) => {
    await inviteSub(tok, email);
    expect(await activate(u.owner, tok)).toBe("active");
  };

  it("is the server's only, and so are its helpers", async () => {
    for (const q of [
      sql`select app.save_typed_phone(gen_random_uuid(), gen_random_uuid(), '+919800000001', true)`,
      sql`select app.open_invitation_email('email', 'x@example.com')`,
      sql`select * from app.open_invitation_emails(true, '', 5)`,
      sql`select app.activate_open_invitations('x@example.com', true)`,
      sql`select app.used_invitation_email('x')`,
      sql`select app.finish_added_user('x', 'x', '+919800000001')`, sql`select app.apply_invitation(gen_random_uuid(), gen_random_uuid())`]) {
      await fails(as(u.owner, (tx) => tx.execute(q)), /permission denied/);
      await fails(withAnon(t.admin, (tx) => tx.execute(q)), /permission denied/);
    }
    await fails(withAnon(t.admin, (tx) => tx.execute(sql`select app.activate_invitation('x')`)), /permission denied/);
    await inviteSub("open", "open@example.com");
    await fails(finish("open", "Open", null), /not allowed/); // not on the team yet
  });

  it("gives a new account its name and its WhatsApp sign-in number", async () => {
    const id = await t.createUser("asha@example.com");
    await t.admin.execute(sql`update profiles set full_name = null where id = ${id}`);
    await add("asha", "asha@example.com");
    expect(await finish("asha", "  Asha Rao ", "+919811100001")).toBe("linked");
    expect(await loginPhone(id)).toBe("+919811100001");
    expect(await profile(id)).toEqual({ name: "Asha Rao", phone: "+919811100001" });
  });

  it("never takes a number from the account that signs in with it", async () => {
    const id = await t.createUser("ravi@example.com");
    await add("ravi", "ravi@example.com");
    expect(await finish("ravi", "Ravi", "+919811100001")).toBe("taken");
    expect(await loginPhone(id)).toBeNull();
    expect(await one(sql`select p.email from login_phones lp join profiles p on p.id = lp.user_id where lp.phone = '+919811100001'`)).toEqual({ email: "asha@example.com" });
  });

  it("doesn't let a typed number sign in to an account someone already uses", async () => {
    const used = await t.createUser("used@example.com");
    await signedIn(used);
    await t.admin.execute(sql`update profiles set full_name = 'Their Name' where id = ${used}`);
    await add("used", "used@example.com");
    expect(await finish("used", "Other Name", "+919811100002")).toBe("unconfirmed");
    expect(await loginPhone(used)).toBeNull();
    expect(await profile(used)).toEqual({ name: "Their Name", phone: "+919811100002" });

    // Never signed in, but already on a team elsewhere: neither the sign-in number nor the profile's phone.
    const elsewhere = await t.createUser("elsewhere@example.com");
    await inviteSub("else-rival", "elsewhere@example.com", "user", u.rival, { agency: rivalAgency, sub: rivalSub });
    expect(await activate(u.rival, "else-rival")).toBe("active");
    await add("else", "elsewhere@example.com");
    expect(await finish("else", null, "+919811100003")).toBe("unconfirmed");
    expect(await loginPhone(elsewhere)).toBeNull();
    expect((await profile(elsewhere)).phone).toBeNull();
  });
});

describe("log in as", () => {
  it("is refused for someone who also works in another agency, whose data the session would open", async () => {
    const worker = await t.createUser("worker@example.com");
    await signedIn(worker);
    await inviteSub("worker", "worker@example.com");
    expect(await activate(u.owner, "worker")).toBe("active");
    // The key is the platform owner's to switch on (docs/HIERARCHY.md "Log in as").
    await t.admin.execute(sql`insert into agency_superadmin_keys (agency_id, permission_key) values (${agencyId}, 'users.impersonate')`);
    const start = () => as(u.owner, (tx) => tx.execute(sql`select app.start_impersonation(${sub}::uuid, ${worker}::uuid, null)`));
    await start();
    await inviteSub("worker-rival", "worker@example.com", "admin", u.rival, { agency: rivalAgency, sub: rivalSub });
    expect(await activate(u.rival, "worker-rival")).toBe("active");
    await fails(start(), /also works in another agency/);
  });
});

describe("invitations not accepted yet", () => {
  const service = <T extends Record<string, unknown>>(q: ReturnType<typeof sql>) => withService(t.admin, async (tx) => [...(await tx.execute<T>(q))]);
  const activateAll = async (email: string, expired = false) => (await service<{ n: number }>(sql`select app.activate_open_invitations(${email}, ${expired}) as n`))[0]!.n;
  const find = async (channel: string, id: string) => (await service<{ e: string | null }>(sql`select app.open_invitation_email(${channel}, ${id}) as e`))[0]!.e;
  const setPhone = (tok: string, phone: string) => t.admin.execute(sql`update invitations set phone = ${phone} where token_hash = ${hex(token(tok))}`);
  const age = (id: string) => t.admin.execute(sql`update auth.users set created_at = now() - interval '30 days' where id = ${id}`);

  it("are found by email or by the phone they were sent with, only while open", async () => {
    await inviteAgency("late", "Late@example.com", "staff", u.owner, agencyId, "+919811100011");
    expect(await find("email", " late@Example.com")).toBe("late@example.com");
    expect(await find("whatsapp", "+919811100011")).toBe("late@example.com");
    expect(await find("whatsapp", "+919811100012")).toBeNull();
    await t.admin.execute(sql`update invitations set expires_at = now() - interval '1 minute' where token_hash = ${hex(token("late"))}`);
    expect(await find("email", "late@example.com")).toBeNull();
    await t.admin.execute(sql`update invitations set expires_at = now() + interval '1 day', revoked_at = now() where token_hash = ${hex(token("late"))}`);
    expect(await find("email", "late@example.com")).toBeNull();
  });

  it("put a new account on every team it was invited to, with its phone, once", async () => {
    await inviteAgency("both-a", "both@example.com", "staff", u.owner, agencyId, "+919811100013");
    await inviteSub("both-b", "both@example.com", "user", u.rival, { agency: rivalAgency, sub: rivalSub });
    expect(await activateAll("both@example.com")).toBe(0); // no account yet: still open
    const id = await t.createUser("both@example.com");
    expect(await activateAll("BOTH@example.com")).toBe(2);
    expect(await one(sql`select role from agency_members where agency_id = ${agencyId} and user_id = ${id}`)).toEqual({ role: "staff" });
    expect(await one(sql`select modules from sub_account_members where sub_account_id = ${rivalSub} and user_id = ${id}`)).toEqual({ modules: ["contacts"] });
    expect(await loginPhone(id)).toBe("+919811100013");
    expect(await one(sql`select count(*)::int as n from invitations where lower(email) = 'both@example.com' and accepted_by = ${id}`)).toEqual({ n: 2 });
    expect(await activateAll("both@example.com")).toBe(0);
    expect((await service<{ e: string }>(sql`select app.used_invitation_email(${token("both-a")}) as e`))[0]!.e).toBe("both@example.com");
  });

  it("keep a cancelled one cancelled, an expired one unless asked, and the role of someone already there", async () => {
    const id = await t.createUser("mixed@example.com");
    await inviteAgency("mixed-old", "mixed@example.com");
    await t.admin.execute(sql`update invitations set expires_at = now() - interval '1 day' where token_hash = ${hex(token("mixed-old"))}`);
    await inviteSub("mixed-gone", "mixed@example.com");
    await t.admin.execute(sql`update invitations set revoked_at = now() where token_hash = ${hex(token("mixed-gone"))}`);
    expect(await activateAll("mixed@example.com")).toBe(0);
    expect(await activateAll("mixed@example.com", true)).toBe(1);
    expect(await one(sql`select 1 as x from sub_account_members where user_id = ${id}`)).toBeUndefined();

    await inviteAgency("owner-again", "owner@example.com", "staff");
    expect(await activateAll("owner@example.com")).toBe(0);
    expect(await one(sql`select role from agency_members where agency_id = ${agencyId} and user_id = ${u.owner}`)).toEqual({ role: "owner" });
    expect(await one(sql`select accepted_at is not null as used from invitations where token_hash = ${hex(token("owner-again"))}`)).toEqual({ used: true });
  });

  it("give the phone to an account Google made just now, not to one its person already used", async () => {
    await inviteSub("google", "google@example.com");
    await setPhone("google", "+919811100014");
    const fresh = await t.createUser("google@example.com");
    await signedIn(fresh);
    expect(await activateAll("google@example.com")).toBe(1);
    expect(await loginPhone(fresh)).toBe("+919811100014");

    const old = await t.createUser("oldhand@example.com");
    await signedIn(old);
    await age(old);
    await inviteSub("oldhand", "oldhand@example.com");
    await setPhone("oldhand", "+919811100015");
    expect(await activateAll("oldhand@example.com")).toBe(1);
    expect(await loginPhone(old)).toBeNull();
  });

  it("are listed for the super admin's page a few at a time, without member portal logins", async () => {
    await t.admin.execute(sql`update invitations set revoked_at = now() where accepted_at is null and revoked_at is null`);
    for (const n of ["a", "b", "c"]) await inviteSub(`list-${n}`, `list-${n}@example.com`);
    await inviteSub("list-b2", "List-B@example.com", "admin");
    await inviteSub("list-m", "member@example.com");
    await t.admin.execute(sql`update invitations set expires_at = now() - interval '1 day' where token_hash = ${hex(token("list-c"))}`);
    const list = async (expired: boolean, after: string, limit: number) => (await service<{ email: string; total: string }>(sql`select * from app.open_invitation_emails(${expired}, ${after}, ${limit})`)).map((r) => [r.email, Number(r.total)]);
    expect(await list(false, "", 1)).toEqual([["list-a@example.com", 2]]);
    expect(await list(false, "list-a@example.com", 5)).toEqual([["list-b@example.com", 1]]);
    expect((await list(true, "", 5)).map((r) => r[0])).toEqual(["list-a@example.com", "list-b@example.com", "list-c@example.com"]);
  });
});

describe("My profile's one phone number (app.save_my_phone)", () => {
  const save = (id: string, phone: string) => as(id, async (tx) => (await tx.execute<{ r: string }>(sql`select app.save_my_phone(${phone}) as r`))[0]!.r);

  it("saves the team's phone and the sign-in number together, replaces the old one, and frees it", async () => {
    const [a, b] = [await t.createUser("one-phone@example.com"), await t.createUser("two-phone@example.com")];
    expect(await save(a, "+919811100021")).toBe("linked");
    expect([await loginPhone(a), (await profile(a)).phone]).toEqual(["+919811100021", "+919811100021"]);
    // Someone else can't have it, and nothing of theirs changes.
    expect(await save(b, "+919811100022")).toBe("linked");
    expect(await save(b, "+919811100021")).toBe("taken");
    expect([await loginPhone(b), (await profile(b)).phone]).toEqual(["+919811100022", "+919811100022"]);
    // Changed: the old number is free again.
    expect(await save(a, "+919811100023")).toBe("linked");
    expect(await save(b, "+919811100021")).toBe("linked");
    expect(await loginPhone(a)).toBe("+919811100023");
    // Emptied: neither is left.
    expect(await save(a, "")).toBe("removed");
    expect([await loginPhone(a), (await profile(a)).phone]).toEqual([null, ""]);
    await fails(save(a, "98111 00021"), /invalid phone/);
  });

  it("is only the person's own to change: signed in, and not while someone views as them", async () => {
    await fails(withAnon(t.admin, (tx) => tx.execute(sql`select app.save_my_phone('+919811100024')`)), /permission denied/);
    const [s] = [...(await t.admin.execute<{ id: string }>(sql`insert into impersonation_sessions (agency_id, sub_account_id, impersonator_user_id, target_user_id, expires_at)
      values (${agencyId}, ${sub}, ${u.owner}, ${u.clientAdmin}, now() + interval '1 hour') returning id`))];
    await fails(withUser(t.admin, { sub: u.clientAdmin, imp: s!.id }, (tx) => tx.execute(sql`select app.save_my_phone('+919811100024')`)), /they change their own sign-in/);
    expect(await loginPhone(u.clientAdmin)).toBeNull();
  });
});
