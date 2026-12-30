import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withUser, type UserTx } from "../src/client";
import { agencyMembers } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

// Formatting of chat messages (1539, docs/COMM-HUB.md "Formatting"): kept next to the plain text, only ranges of it, and only
// through the functions that decide who may post and edit.
let t: TestDb;
const U = {} as Record<"owner" | "staff" | "stranger", string>;
let topic: string;

const val = async <T>(user: string, query: ReturnType<typeof sql>) => (await withUser(t.admin, { sub: user }, (tx: UserTx) => tx.execute<{ v: T }>(query)))[0]!.v;
const row = async (id: string) => (await t.admin.execute<{ body: string; body_format: unknown; edited_at: string | null }>(sql`select body, body_format, edited_at from comm_messages where id = ${id}::uuid`))[0]!;
const post = (user: string, body: string, format: unknown) =>
  val<string>(user, sql`select app.comm_post_formatted(${topic}::uuid, ${body}, null::uuid, false, '{}'::uuid[], '[]'::jsonb, null::uuid, ${JSON.stringify(format)}::jsonb) as v`);
const edit = (user: string, id: string, body: string, format: unknown) => val(user, sql`select app.comm_edit_formatted(${id}::uuid, ${body}, ${format === null ? null : JSON.stringify(format)}::jsonb) as v`);
const BOLD = [{ s: 0, e: 5, k: "b" }];

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "stranger"] as const) U[k] = await t.createUser(`format-${k}@example.com`);
  const agency = await val<string>(U.owner, sql`select app.create_agency('Format', 'format') as v`);
  await val(U.stranger, sql`select app.create_agency('Elsewhere', 'format-elsewhere') as v`);
  await t.admin.insert(agencyMembers).values({ agencyId: agency, userId: U.staff, role: "staff" });
  topic = (await t.admin.execute<{ id: string }>(sql`select t.id from comm_topics t join comm_conversations c on c.id = t.conversation_id where c.agency_id = ${agency} and c.kind = 'internal_team' and t.is_default`))[0]!.id;
});
afterAll(async () => {
  await t?.cleanup();
});

describe("chat formatting in the database", () => {
  it("keeps the text plain and only real ranges of it", async () => {
    const id = await post(U.owner, "hello 🎉", [...BOLD, { s: 6, e: 8, k: "i", href: "javascript:alert(1)" }, { s: 0, e: 3, k: "script" }, { s: 0, e: 99, k: "b" }, { s: 3, e: 3, k: "b" }, { s: "x", e: 2, k: "b" }, "b", null, { s: -1, e: 2, k: "b" }]);
    expect(await row(id)).toMatchObject({ body: "hello 🎉", body_format: [...BOLD, { s: 6, e: 8, k: "i" }], edited_at: null });
    expect((await row(await post(U.owner, "plain", { s: 0 }))).body_format).toBeNull();
    expect((await row(await post(U.owner, "many", Array.from({ length: 900 }, () => ({ s: 0, e: 1, k: "b" }))))).body_format).toHaveLength(500);
  });

  it("only its writer changes it, and a change of formatting alone is an edit", async () => {
    const id = await post(U.owner, "hello", BOLD);
    await expect(edit(U.staff, id, "hello", null)).rejects.toThrow();
    await expect(edit(U.stranger, id, "hello", null)).rejects.toThrow();
    await edit(U.owner, id, "hello", BOLD);
    expect((await row(id)).edited_at).toBeNull();
    await edit(U.owner, id, "hello", [{ s: 0, e: 5, k: "i" }]);
    expect(await row(id)).toMatchObject({ body_format: [{ s: 0, e: 5, k: "i" }], edited_at: expect.anything() });
    await edit(U.owner, id, "hello you", [{ s: 6, e: 9, k: "b" }]);
    expect(await row(id)).toMatchObject({ body: "hello you", body_format: [{ s: 6, e: 9, k: "b" }] });
  });

  it("an edit from a page that doesn't know formatting, and a delete, leave none behind", async () => {
    const id = await post(U.owner, "hello", BOLD);
    await val(U.owner, sql`select app.comm_edit_message(${id}::uuid, 'other text') as v`);
    expect(await row(id)).toMatchObject({ body: "other text", body_format: null });
    const gone = await post(U.owner, "hello", BOLD);
    await val(U.owner, sql`select app.comm_delete_message(${gone}::uuid) as v`);
    expect((await row(gone)).body_format).toBeNull();
  });

  it("nobody outside the chat can post, and nobody writes the column directly", async () => {
    await expect(post(U.stranger, "hello", BOLD)).rejects.toThrow();
    const id = await post(U.owner, "hello", null);
    await withUser(t.admin, { sub: U.owner }, (tx) => tx.execute(sql`update comm_messages set body_format = '[]'::jsonb where id = ${id}::uuid`)).catch(() => undefined);
    expect((await row(id)).body_format).toBeNull();
    await expect(withAnon(t.admin, (tx) => tx.execute(sql`select app.comm_post_formatted(${topic}::uuid, 'x', null::uuid, false, '{}'::uuid[], '[]'::jsonb, null::uuid, '[]'::jsonb)`))).rejects.toThrow();
    await expect(withAnon(t.admin, (tx) => tx.execute(sql`select app.comm_edit_formatted(${id}::uuid, 'x', null::jsonb)`))).rejects.toThrow();
  });
});
