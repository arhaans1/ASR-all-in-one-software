import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService, withUser } from "../src/client";
import { agencies, mediaAssets, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Library files in Cloudflare R2 (docs/R2.md, migration 0914): media_assets.storage says where a file is kept, the
 * stored-copies job skips R2 images, and the tick's R2 purge asks which top folders are gone (app_service only).
 */
let t: TestDb;
let agency: string;
let sub: string;

const file = (name: string, storage?: "supabase" | "r2", mime = "image/png") =>
  t.admin
    .insert(mediaAssets)
    .values({ agencyId: agency, subAccountId: sub, name, path: `${sub}/brand/${name}`, mime, sizeBytes: 1000, ...(storage ? { storage } : {}) })
    .returning()
    .then((r) => r[0]!);

beforeAll(async () => {
  t = await createTestDb();
  agency = (await t.admin.insert(agencies).values({ name: "R2 agency", slug: "r2-agency" }).returning())[0]!.id;
  sub = (await t.admin.insert(subAccounts).values({ agencyId: agency, name: "R2 client" }).returning())[0]!.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("R2 storage", () => {
  it("files are in Supabase Storage unless marked R2; nothing else is accepted", async () => {
    expect((await file("old.png")).storage).toBe("supabase");
    expect((await file("new.png", "r2")).storage).toBe("r2");
    await expect(t.admin.execute(sql`insert into public.media_assets (agency_id, sub_account_id, name, path, mime, storage) values (${agency}, ${sub}, 'x', ${`${sub}/brand/x.png`}, 'image/png', 'gcs')`)).rejects.toThrow();
  });

  it("only Supabase images get stored copies", async () => {
    await file("copy-me.png");
    await file("in-r2.png", "r2");
    const due = await withService(t.admin, async (tx) => (await tx.execute<{ path: string }>(sql`select * from app.image_variants_due(50)`)).map((r) => r.path));
    expect(due).toContain(`${sub}/brand/copy-me.png`);
    expect(due).not.toContain(`${sub}/brand/in-r2.png`);
  });

  it("lists the top folders that are no longer a client account or agency; only app_service", async () => {
    const gone = "11111111-2222-4333-8444-555555555555";
    const ids = `{${[sub, agency, gone, gone].join(",")}}`;
    const rows = await withService(t.admin, (tx) => tx.execute<{ id: string }>(sql`select app.orphan_place_ids(${ids}::uuid[]) as id`));
    expect(rows.map((r) => r.id)).toEqual([gone]);
    await expect(withAnon(t.admin, (tx) => tx.execute(sql`select app.orphan_place_ids(${ids}::uuid[])`))).rejects.toThrow();
    const user = await t.createUser("r2-owner@example.com");
    await expect(withUser(t.admin, { sub: user }, (tx) => tx.execute(sql`select app.orphan_place_ids(${ids}::uuid[])`))).rejects.toThrow();
  });
});
