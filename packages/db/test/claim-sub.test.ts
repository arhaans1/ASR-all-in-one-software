import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDatabase, withAnon, withService, withUser, type Database, type UserClaims, type UserTx } from "../src/client";
import { createTestDb, type TestDb } from "./helpers";

/**
 * withUser now also sets request.jwt.claim.sub to the claims' "sub". auth.uid() reads that setting first and only
 * parses the claims JSON when it is empty, so row-level security, which calls auth.uid() for every row it checks, no
 * longer parses the JSON for each row. These tests run the previous withUser (copied below) and the new one side by
 * side: the same person, claims and role inside, the same errors, nothing left behind afterwards. They also check that
 * nothing a signed-in person can run changes the claims inside the transaction, which would make the two disagree.
 */

// As of #300.
const oldWithUser = <T>(db: Database, claims: UserClaims, fn: (tx: UserTx) => Promise<T>): Promise<T> => {
  if (!claims.sub) throw new Error("withUser: claims.sub is required");
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('request.jwt.claims', ${JSON.stringify({ ...claims, role: "authenticated" })}, true), set_config('role', 'authenticated', true)`,
    );
    if (claims.imp) await tx.execute(sql`select app.assert_impersonation()`);
    return fn(tx);
  });
};

let t: TestDb;
let one: Database; // one connection, so "afterwards" is the same session
let alice: string;
let bob: string;

const who = sql`select auth.uid() as uid, current_user as u, current_setting('role') as r,
  current_setting('request.jwt.claims', true) as claims`;
const failure = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: Error) => (e.cause as Error | undefined)?.message ?? e.message,
  );

beforeAll(async () => {
  t = await createTestDb();
  one = createDatabase(t.url, { max: 1 });
  alice = await t.createUser("alice-claims@test.dev");
  bob = await t.createUser("bob-claims@test.dev");
});

afterAll(async () => {
  await one?.$client.end();
  await t?.cleanup();
});

describe("withUser sets request.jwt.claim.sub", () => {
  it("auth.uid(), the claims and the role are the same as before", async () => {
    const claimSets: UserClaims[] = [
      { sub: alice },
      { sub: bob, email: "bob-claims@test.dev" },
      { sub: alice, role: "anon", email: "x@test.dev", aal: "aal1", session_id: "s1", app_metadata: { provider: "email" }, user_metadata: {} },
      { sub: bob.toUpperCase() },
    ];
    for (const claims of claimSets) {
      const before = [...(await oldWithUser(one, claims, (tx) => tx.execute(who)))];
      const after = [...(await withUser(one, claims, (tx) => tx.execute(who)))];
      expect(after).toEqual(before);
      expect(after[0]!.uid).toBe(claims.sub.toLowerCase());
      expect(after[0]!.r).toBe("authenticated");
      // Inside the transaction the setting holds exactly the claims' sub.
      expect(await withUser(one, claims, async (tx) => [...(await tx.execute(sql`select current_setting('request.jwt.claim.sub') as s`))][0]!.s)).toBe(claims.sub);
    }
  });

  it("auth.uid() is the same for every row a statement checks", async () => {
    const q = sql`select count(*)::int as n, count(distinct auth.uid())::int as d, min(auth.uid()::text) as uid from generate_series(1, 500)`;
    const before = [...(await oldWithUser(one, { sub: alice }, (tx) => tx.execute(q)))];
    const after = [...(await withUser(one, { sub: alice }, (tx) => tx.execute(q)))];
    expect(after).toEqual(before);
    expect(after).toEqual([{ n: 500, d: 1, uid: alice }]);
  });

  it("an id that isn't a uuid fails the same way", async () => {
    const q = sql`select auth.uid()`;
    const before = await failure(oldWithUser(one, { sub: "not-a-uuid" }, (tx) => tx.execute(q)));
    const after = await failure(withUser(one, { sub: "not-a-uuid" }, (tx) => tx.execute(q)));
    expect(after).toBe(before);
    expect(after).toMatch(/invalid input syntax for type uuid/);
    expect(await failure(withUser(one, { sub: "" }, (tx) => tx.execute(q)))).toBe("withUser: claims.sub is required");
  });

  it("a live impersonation is checked as before, and an ended one is refused the same way", async () => {
    const [a] = await t.admin.execute<{ id: string }>(sql`insert into public.agencies (name, slug) values ('Claims agency', 'claims-agency') returning id`);
    const [sub] = await t.admin.execute<{ id: string }>(sql`insert into public.sub_accounts (agency_id, name) values (${a!.id}, 'Claims client') returning id`);
    const [s] = await t.admin.execute<{ id: string }>(sql`
      insert into public.impersonation_sessions (agency_id, sub_account_id, impersonator_user_id, target_user_id, expires_at)
      values (${a!.id}, ${sub!.id}, ${alice}, ${bob}, now() + interval '1 hour') returning id`);
    const claims = { sub: bob, imp: s!.id };
    const q = sql`select auth.uid() as uid, app.impersonator_id() as by`;
    const before = [...(await oldWithUser(one, claims, (tx) => tx.execute(q)))];
    expect(before).toEqual([{ uid: bob, by: alice }]);
    expect([...(await withUser(one, claims, (tx) => tx.execute(q)))]).toEqual(before);
    await t.admin.execute(sql`update public.impersonation_sessions set ended_at = now() where id = ${s!.id}`);
    const refusedBefore = await failure(oldWithUser(one, claims, (tx) => tx.execute(q)));
    expect(refusedBefore).not.toBe("ok");
    expect(await failure(withUser(one, claims, (tx) => tx.execute(q)))).toBe(refusedBefore);
  });

  it("nothing is left behind for the next transaction on the same connection", async () => {
    await withUser(one, { sub: alice }, (tx) => tx.execute(sql`select 1`));
    const plain = [...(await one.transaction((tx) => tx.execute(who)))];
    expect(plain[0]!.uid).toBeNull();
    const anon = [...(await withAnon(one, (tx) => tx.execute(who)))];
    expect(anon[0]).toMatchObject({ uid: null, r: "anon" });
    // app_service can't call auth.uid(): read the setting itself.
    const service = [...(await withService(one, (tx) => tx.execute(sql`select current_setting('role') as r, current_setting('request.jwt.claim.sub', true) as sub`)))];
    expect(service[0]).toMatchObject({ r: "app_service", sub: "" });
    const next = [...(await withUser(one, { sub: bob }, (tx) => tx.execute(who)))];
    expect(next[0]!.uid).toBe(bob);
  });

  it("only app.resolve_api_token changes the claims, and only anon can run it", async () => {
    // If a function a signed-in person can run set request.jwt.claims, auth.uid() would keep returning the claim.sub
    // withUser set instead of following the new claims.
    const rows = await t.admin.execute<{ fn: string; anon: boolean; authenticated: boolean; service: boolean }>(sql`
      select n.nspname || '.' || p.proname as fn,
        has_function_privilege('anon', p.oid, 'execute') as anon,
        has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
        has_function_privilege('app_service', p.oid, 'execute') as service
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname not in ('pg_catalog', 'information_schema') and p.prosrc ~* 'set_config\\s*\\(\\s*''request\\.jwt\\.claim'
      order by 1`);
    expect([...rows]).toEqual([{ fn: "app.resolve_api_token", anon: true, authenticated: false, service: false }]);
  });
});
