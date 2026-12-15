import { mediaAssets, mediaShortLinks, withAnon, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createSubAccount,
  findShortLinkFile,
  libraryShortCode,
  mediaFileUrl,
  newShortCode,
  SHORT_CODE,
  SHORT_LINK_SIGNED_SECONDS,
  shortLinkTarget,
  type ShortLinkFile,
} from "../src";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const anon = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);

async function file(sub: string, name: string, kind: "image" | "pdf" = "pdf") {
  const [row] = await t.admin
    .insert(mediaAssets)
    .values({
      agencyId,
      subAccountId: sub,
      name,
      bucket: kind === "pdf" ? "library" : "media",
      path: `${sub}/${kind === "pdf" ? "docs" : "other"}/${name}`,
      mime: kind === "pdf" ? "application/pdf" : "image/png",
      sizeBytes: 10,
    })
    .returning({ id: mediaAssets.id });
  return row!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Client Co" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other Co" }));
  await as(outsider, (tx) => createAgency(tx, { name: "Elsewhere", slug: "elsewhere" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("short codes", () => {
  it("are 8 random characters from a URL-safe alphabet without look-alikes", () => {
    const codes = new Set(Array.from({ length: 500 }, () => newShortCode()));
    expect(codes.size).toBe(500);
    for (const code of codes) {
      expect(code).toMatch(SHORT_CODE);
      expect(code).not.toMatch(/[ilou]/);
    }
    expect(newShortCode(() => new Uint8Array([0, 1, 9, 10, 31, 32, 255, 200]))).toBe("019az0z8");
  });
});

describe("a file's short link", () => {
  it("is made once by someone who can read the file and reused after that", async () => {
    const id = await file(subAccountId, "brochure.pdf");
    const code = await as(owner, (tx) => libraryShortCode(tx, subAccountId, id, owner));
    expect(code).toMatch(SHORT_CODE);
    expect(await as(owner, (tx) => libraryShortCode(tx, subAccountId, id, owner))).toBe(code);
    const rows = await t.admin.select().from(mediaShortLinks).where(eq(mediaShortLinks.mediaAssetId, id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ code, agencyId, subAccountId, createdBy: owner });
  });

  it("tries another code when one is taken", async () => {
    const first = await file(subAccountId, "one.pdf");
    const second = await file(subAccountId, "two.pdf");
    await as(owner, (tx) => libraryShortCode(tx, subAccountId, first, owner, () => "taken234"));
    const tries = ["taken234", "taken234", "fresh567"];
    expect(await as(owner, (tx) => libraryShortCode(tx, subAccountId, second, owner, () => tries.shift()!))).toBe("fresh567");
  });

  it("isn't made for a file in another account, someone else's file or an archived file", async () => {
    const id = await file(subAccountId, "private.pdf");
    expect(await as(owner, (tx) => libraryShortCode(tx, otherSub, id, owner))).toBeNull();
    expect(await as(outsider, (tx) => libraryShortCode(tx, subAccountId, id, outsider))).toBeNull();
    const archived = await file(subAccountId, "old.pdf");
    await t.admin.update(mediaAssets).set({ deletedAt: new Date() }).where(eq(mediaAssets.id, archived));
    expect(await as(owner, (tx) => libraryShortCode(tx, subAccountId, archived, owner))).toBeNull();
    expect(await t.admin.select().from(mediaShortLinks).where(eq(mediaShortLinks.mediaAssetId, id))).toEqual([]);
  });
});

describe("opening a short link (signed out)", () => {
  it("finds the live file, and nothing once it's archived or its account is", async () => {
    const id = await file(subAccountId, "menu.pdf");
    const code = (await as(owner, (tx) => libraryShortCode(tx, subAccountId, id, owner)))!;
    expect(await anon((tx) => findShortLinkFile(tx, code))).toEqual({ bucket: "library", storage: "supabase", path: `${subAccountId}/docs/menu.pdf`, mime: "application/pdf", name: "menu.pdf" });
    expect(await anon((tx) => findShortLinkFile(tx, "zzzzzzzz"))).toBeNull();
    expect(await anon((tx) => findShortLinkFile(tx, "../x"))).toBeNull();
    expect(await anon((tx) => findShortLinkFile(tx, code.toUpperCase()))).toBeNull();
    // Signed out, the table itself stays closed.
    expect(await anon((tx) => tx.execute(sql`select * from public.media_short_links`)).catch(() => "denied")).toBe("denied");

    await t.admin.execute(sql`update public.sub_accounts set deleted_at = now() where id = ${subAccountId}`);
    expect(await anon((tx) => findShortLinkFile(tx, code))).toBeNull();
    await t.admin.execute(sql`update public.sub_accounts set deleted_at = null where id = ${subAccountId}`);
    expect(await anon((tx) => findShortLinkFile(tx, code))).not.toBeNull();

    await t.admin.update(mediaAssets).set({ deletedAt: new Date() }).where(eq(mediaAssets.id, id));
    expect(await anon((tx) => findShortLinkFile(tx, code))).toBeNull();
    // Restored: the same link works again.
    await t.admin.update(mediaAssets).set({ deletedAt: null }).where(eq(mediaAssets.id, id));
    expect(await anon((tx) => findShortLinkFile(tx, code))).not.toBeNull();
  });

  it("goes to an image's public address, or to a fresh signed link for a document", async () => {
    const image: ShortLinkFile = { bucket: "media", storage: "supabase", path: `${subAccountId}/other/logo.png`, mime: "image/png", name: "logo.png" };
    const calls: [string, string, number][] = [];
    const store = (kind: "library", storage: "supabase" | "r2") => ({
      signedUrl: async (path: string, seconds: number) => {
        calls.push([`${kind}:${storage}`, path, seconds]);
        return `https://files.example/${path}?token=${calls.length}`;
      },
    });
    expect(await shortLinkTarget(image, store)).toBe(mediaFileUrl({ path: image.path, storage: "supabase" }));
    expect(calls).toEqual([]);
    const doc: ShortLinkFile = { bucket: "library", storage: "r2", path: `${subAccountId}/docs/a.pdf`, mime: "application/pdf", name: "a.pdf" };
    expect(await shortLinkTarget(doc, store)).toBe(`https://files.example/${doc.path}?token=1`);
    expect(await shortLinkTarget(doc, store)).toBe(`https://files.example/${doc.path}?token=2`);
    expect(calls).toEqual([
      ["library:r2", doc.path, SHORT_LINK_SIGNED_SECONDS],
      ["library:r2", doc.path, SHORT_LINK_SIGNED_SECONDS],
    ]);
  });
});
