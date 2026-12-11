import { kbArticles, platformAdmins, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { BUILT_IN_KB_FILES } from "../src/kb-articles.generated";
import {
  BUILT_IN_KB_ID_PREFIX,
  builtInKbArticles,
  createKbArticle,
  deleteKbArticle,
  getKbArticle,
  kbLinksUnder,
  parseKbFile,
  searchKbArticles,
  syncKbArticles,
  updateKbArticle,
  type KbArticleInput,
} from "../src";

/** docs/SUPPORT.md "Help center" */
let t: TestDb;
let staff: string;
let customer: string;
const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);

beforeAll(async () => {
  t = await createTestDb();
  staff = await t.createUser("support@example.com");
  customer = await t.createUser("customer@example.com");
  await t.admin.insert(platformAdmins).values({ userId: staff, role: "support" });
});
afterAll(async () => {
  await t?.cleanup();
});

const article = (slug: string, body: string, extra: Partial<KbArticleInput> = {}): KbArticleInput => ({ slug, title: slug, summary: "", audience: "account", area: "general", position: 10, bodyMd: body, ...extra });

describe("help articles", () => {
  // Runs first, while the table is empty: Help shows the built-in guides until staff bring them in.
  it("serves the built-in guides while no article has been added", async () => {
    const built = builtInKbArticles();
    const all = await as(customer, (tx) => searchKbArticles(tx, "", { limit: 200 }));
    expect(all.length).toBe(built.filter((a) => a.audience !== "admin").length);
    expect(all.every((h) => h.id.startsWith(BUILT_IN_KB_ID_PREFIX) && h.published)).toBe(true);
    const account = built.find((a) => a.audience === "account")!;
    const found = await as(customer, (tx) => searchKbArticles(tx, account.title));
    expect(found.map((h) => h.slug)).toContain(account.slug);
    const got = await as(customer, (tx) => getKbArticle(tx, account.slug));
    expect(got?.title).toBe(account.title);
    expect(got?.bodyHtml.length).toBeGreaterThan(0);
    // Super admin guides stay staff-only, as in the table's row-level security.
    const admin = built.find((a) => a.audience === "admin");
    if (admin) {
      expect(await as(customer, (tx) => getKbArticle(tx, admin.slug))).toBeNull();
      expect((await as(staff, (tx) => getKbArticle(tx, admin.slug)))?.slug).toBe(admin.slug);
    }
    expect(await as(customer, (tx) => searchKbArticles(tx, "zebra unicorn"))).toEqual([]);
  });

  it("staff write, customers read published ones, and search ranks title over body with prefix matching", async () => {
    await as(staff, (tx) => createKbArticle(tx, { ...article("automations", "Build workflows with triggers and actions."), title: "Automations", published: true }));
    await as(staff, (tx) => createKbArticle(tx, { ...article("contacts", "Contacts can enter automations from a tag."), title: "Contacts", published: true }));
    await as(staff, (tx) => createKbArticle(tx, article("secret-draft", "Automations draft")));
    await expect(as(customer, (tx) => createKbArticle(tx, article("mine", "x")))).rejects.toThrow("Only support staff");
    await expect(as(staff, (tx) => createKbArticle(tx, article("contacts", "again")))).rejects.toThrow("already uses that address");
    await expect(as(staff, (tx) => createKbArticle(tx, article("Bad Slug", "x")))).rejects.toThrow("lowercase letters");

    const hits = await as(customer, (tx) => searchKbArticles(tx, "automations"));
    expect(hits.map((h) => h.slug)).toEqual(["automations", "contacts"]);
    expect(hits[1]!.snippet).toContain("[[automations]]");
    expect((await as(customer, (tx) => searchKbArticles(tx, "autom"))).map((h) => h.slug)).toEqual(["automations", "contacts"]);
    expect((await as(staff, (tx) => searchKbArticles(tx, "automations"))).map((h) => h.slug)).toContain("secret-draft");
    expect(await as(customer, (tx) => searchKbArticles(tx, "zebra unicorn"))).toEqual([]);
    expect((await as(customer, (tx) => searchKbArticles(tx, ""))).map((h) => h.slug)).toEqual(["automations", "contacts"]);

    const got = await as(customer, (tx) => getKbArticle(tx, "automations"));
    expect(got?.bodyHtml).toBe("<p>Build workflows with triggers and actions.</p>");
    expect(await as(customer, (tx) => getKbArticle(tx, "secret-draft"))).toBeNull();
    const updated = await as(staff, (tx) => updateKbArticle(tx, got!.id, { bodyMd: "See [Contacts](/help/contacts).", published: false }));
    expect(kbLinksUnder(updated.bodyHtml, "/s/abc/help")).toContain('href="/s/abc/help/contacts"');
    await expect(as(customer, (tx) => updateKbArticle(tx, got!.id, { title: "x" }))).rejects.toThrow("wasn't found");
    await as(staff, (tx) => deleteKbArticle(tx, got!.id));
    expect(await as(staff, (tx) => getKbArticle(tx, "automations"))).toBeNull();
  });

  it("syncs built-in articles: adds new ones, updates untouched ones, leaves staff edits alone", async () => {
    const v1 = [article("sync-a", "Version one"), article("sync-b", "Version one")];
    expect(await as(staff, (tx) => syncKbArticles(tx, v1))).toEqual({ added: ["sync-a", "sync-b"], updated: [], unchanged: 0, edited: [] });
    expect(await as(staff, (tx) => syncKbArticles(tx, v1))).toMatchObject({ added: [], updated: [], unchanged: 2 });
    // Staff edit B; the built-in text of both moves on.
    const b = await as(staff, (tx) => getKbArticle(tx, "sync-b"));
    await as(staff, (tx) => updateKbArticle(tx, b!.id, { bodyMd: "Our own words" }));
    expect((await as(staff, (tx) => getKbArticle(tx, "sync-b")))!.edited).toBe(true);
    const v2 = [article("sync-a", "Version two"), article("sync-b", "Version two")];
    expect(await as(staff, (tx) => syncKbArticles(tx, v2))).toMatchObject({ added: [], updated: ["sync-a"], edited: ["sync-b"] });
    const [a] = await t.admin.select().from(kbArticles).where(eq(kbArticles.slug, "sync-a"));
    expect([a!.bodyMd, a!.published]).toEqual(["Version two", true]);
    expect((await as(staff, (tx) => getKbArticle(tx, "sync-b")))!.bodyMd).toBe("Our own words");
    // An article staff wrote themselves at an address a built-in one later uses is kept too.
    await as(staff, (tx) => createKbArticle(tx, { ...article("sync-c", "Staff wrote this"), published: true }));
    expect(await as(staff, (tx) => syncKbArticles(tx, [...v2, article("sync-c", "Built in")]))).toMatchObject({ edited: ["sync-b", "sync-c"] });
    expect((await as(staff, (tx) => getKbArticle(tx, "sync-c")))!.bodyMd).toBe("Staff wrote this");
    await expect(as(customer, (tx) => syncKbArticles(tx, v2))).rejects.toThrow("Only support staff");
  });

  it("parses article files", () => {
    expect(parseKbFile("---\ntitle: Contacts\nsummary: People you work with.\narea: contacts\nposition: 30\n---\n\n# Hi\n", "account", "contacts")).toEqual({
      slug: "contacts",
      title: "Contacts",
      summary: "People you work with.",
      audience: "account",
      area: "contacts",
      position: 30,
      bodyMd: "# Hi\n",
    });
    expect(() => parseKbFile("# no front matter", "account", "x")).toThrow("front matter");
  });

  it("built-in articles are compiled (pnpm kb:build), valid, unique, and only link to each other", () => {
    const root = join(__dirname, "..", "kb");
    const onDisk = ["account", "agency", "admin"].flatMap((audience) => {
      let names: string[] = [];
      try {
        names = readdirSync(join(root, audience)).filter((n) => n.endsWith(".md"));
      } catch {
        names = [];
      }
      return names.map((n) => ({ audience, slug: n.slice(0, -3), text: readFileSync(join(root, audience, n), "utf8") }));
    });
    const key = (f: { audience: string; slug: string }) => `${f.audience}/${f.slug}`;
    expect(BUILT_IN_KB_FILES.map(key).sort()).toEqual(onDisk.map(key).sort());
    for (const f of onDisk) expect(BUILT_IN_KB_FILES.find((g) => key(g) === key(f))?.text, `${key(f)} changed: run pnpm --filter @asr/core kb:build`).toBe(f.text);
    const all = builtInKbArticles();
    const slugs = new Set(all.map((a) => a.slug));
    expect(slugs.size).toBe(all.length);
    for (const a of all) {
      expect(a.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(a.area).toMatch(/^[a-z_]{1,40}$/);
      expect(a.summary.length, `${a.slug} needs a summary`).toBeGreaterThan(10);
      for (const [, link] of a.bodyMd.matchAll(/\]\(\/help\/([a-z0-9-]+)\)/g)) expect(slugs.has(link!), `${a.slug} links to /help/${link}`).toBe(true);
    }
  });
});
