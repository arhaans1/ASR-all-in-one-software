import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService } from "../src/client";
import { agencies, mediaAssets, pages, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Stored WebP copies of Library images (migration 0873): the tick lists images without copies and records them
 * (app_service only); visitors read the copies of the images a published page shows, from its own account only.
 */
let t: TestDb;
let agency: string;
let sub: string;
let other: string;
const STORAGE = "https://x.supabase.co/storage/v1/object/public/media/";

const due = () => withService(t.admin, async (tx) => (await tx.execute<{ id: string; path: string }>(sql`select * from app.image_variants_due(50)`)).map((r) => r.path).sort());
const save = (id: string, list: string) => withService(t.admin, (tx) => tx.execute(sql`select app.image_variants_save(${id}::uuid, ${list}::smallint[], 1600, 900)`));
const claim = () => withService(t.admin, async (tx) => (await tx.execute<{ tag: string }>(sql`select * from app.public_cache_claim(100) as tag`)).map((r) => r.tag).sort());
const copiesOf = (pageId: string) =>
  withAnon(t.admin, async (tx) => (await tx.execute<{ path: string; width: number; variants: number[] | string }>(sql`select * from app.page_image_variants(${pageId}::uuid)`)).map((r) => [r.path, String(r.variants), r.width]));

async function image(subAccountId: string, name: string, mime = "image/png", width: number | null = null) {
  const [m] = await t.admin
    .insert(mediaAssets)
    .values({ agencyId: agency, subAccountId, name, path: `${subAccountId}/brand/${name}`, mime, sizeBytes: 1000, width, height: null })
    .returning();
  return m!;
}

beforeAll(async () => {
  t = await createTestDb();
  agency = (await t.admin.insert(agencies).values({ name: "Img agency", slug: "img-agency" }).returning())[0]!.id;
  sub = (await t.admin.insert(subAccounts).values({ agencyId: agency, name: "Img client" }).returning())[0]!.id;
  other = (await t.admin.insert(subAccounts).values({ agencyId: agency, name: "Other img client" }).returning())[0]!.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("image copies", () => {
  it("lists images without copies (not videos, gifs or odd paths) and records them", async () => {
    const hero = await image(sub, "hero.png");
    await image(sub, "photo.jpg", "image/jpeg");
    await image(sub, "anim.gif", "image/gif");
    await image(sub, "clip.mp4", "video/mp4");
    await t.admin.insert(mediaAssets).values({ agencyId: agency, subAccountId: sub, name: "odd", path: `${sub}/brand/my file.png`, mime: "image/png" });
    expect(await due()).toEqual([`${sub}/brand/hero.png`, `${sub}/brand/photo.jpg`]);
    await save(hero.id, "{320,640,960,1280,1600}");
    expect(await due()).toEqual([`${sub}/brand/photo.jpg`]);
    const [row] = await t.admin.execute<{ variants: number[] | string; width: number; height: number }>(sql`select variants, width, height from public.media_assets where id = ${hero.id}`);
    expect(String(row!.variants)).toMatch(/320,640,960,1280,1600/);
    expect([row!.width, row!.height]).toEqual([1600, 900]);
  });

  it("only app_service lists and records copies", async () => {
    const denied = (q: ReturnType<typeof sql>) =>
      withAnon(t.admin, (tx) => tx.execute(q)).then(
        () => "ok",
        () => "denied",
      );
    expect(await denied(sql`select * from app.image_variants_due(5)`)).toBe("denied");
    const img = await image(sub, "secret.png");
    expect(await denied(sql`select app.image_variants_save(${img.id}::uuid, '{320}'::smallint[], null, null)`)).toBe("denied");
  });

  it("visitors get the copies of a published page's own images; recording copies refreshes its cached copy", async () => {
    const shown = await image(sub, "shown.png");
    const foreign = await image(other, "foreign.png");
    await save(foreign.id, "{320,640}");
    const content = { sections: [{ type: "hero", imageUrl: `${STORAGE}${shown.path}` }, { type: "image", imageUrl: `${STORAGE}${foreign.path}` }] };
    const [p] = await t.admin.insert(pages).values({ agencyId: agency, subAccountId: sub, title: "Home", slug: "img-home", content }).returning();
    // Not published yet: nothing.
    expect(await copiesOf(p!.id)).toEqual([]);
    await t.admin.execute(sql`update public.pages set published_content = content, published_at = now() where id = ${p!.id}`);
    // Published, but the image has no copies yet.
    expect(await copiesOf(p!.id)).toEqual([]);
    await claim();
    await save(shown.id, "{320,640,960}");
    expect(await claim()).toEqual([`site:${sub}`]);
    // Another account's image on the page isn't listed.
    expect(await copiesOf(p!.id)).toEqual([[shown.path, expect.stringMatching(/320,640,960/), 1600]]);
  });

  it("an image no page shows, or one with no copies, doesn't refresh any cached page", async () => {
    await claim();
    const unused = await image(sub, "unused.png");
    await save(unused.id, "{320}");
    const none = await image(sub, "none.png");
    await save(none.id, "{}");
    expect(await claim()).toEqual([]);
  });
});
