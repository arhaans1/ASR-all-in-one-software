import { subAccountMembers, withAnon, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  blogCategories,
  blogPostState,
  blogRss,
  blogSlug,
  createAgency,
  createBlogPost,
  createSubAccount,
  deleteBlogPost,
  getBlogPost,
  listBlogPosts,
  publicBlogIndex,
  publicBlogPost,
  publishBlogPost,
  readingMinutes,
  renderBlogMarkdown,
  unpublishBlogPost,
  updateBlogPost,
} from "../src";

describe("blog helpers", () => {
  it("makes web addresses and tidies categories", () => {
    expect(blogSlug("10 Tips for 2027!")).toBe("10-tips-for-2027");
    expect(blogSlug("Café déjà vu")).toBe("cafe-deja-vu");
    expect(blogSlug("!!!")).toBe("post");
    expect(blogSlug("a".repeat(120))).toHaveLength(80);
    expect(blogCategories(" Tips, tips ,  Growth  hacks,,")).toEqual(["Tips", "Growth hacks"]);
    expect(() => blogCategories(Array.from({ length: 11 }, (_, i) => `c${i}`))).toThrow(/up to 10/);
  });

  it("renders Markdown safely", () => {
    const html = renderBlogMarkdown(
      [
        "## Hello",
        "Some **bold** and a [link](https://example.com) and [bad](javascript:alert(1)).",
        "<script>alert(1)</script><img src=x onerror=alert(1)><img src=\"https://x.test/a.png\" onerror=\"alert(1)\">",
        '<iframe src="https://www.youtube.com/embed/abc"></iframe><iframe src="https://evil.test/x"></iframe>',
        "| a | b |\n| - | - |\n| 1 | 2 |",
      ].join("\n\n"),
    );
    expect(html).toContain("<h2>Hello</h2>");
    expect(html).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer">link</a>');
    expect(html).not.toMatch(/script|onerror|javascript:|evil\.test/);
    expect(html).toContain('<img src="https://x.test/a.png" loading="lazy" />');
    expect(html).toContain('src="https://www.youtube.com/embed/abc"');
    expect(html).toContain("<table>");
  });

  it("knows a post's state, reading time and feed", () => {
    const now = new Date("2026-12-07T10:00:00Z");
    expect(blogPostState({ status: "draft", publishedAt: null }, now)).toBe("draft");
    expect(blogPostState({ status: "published", publishedAt: new Date("2026-12-08T00:00:00Z") }, now)).toBe("scheduled");
    expect(blogPostState({ status: "published", publishedAt: new Date("2026-12-01T00:00:00Z") }, now)).toBe("live");
    expect(readingMinutes("word ".repeat(1000))).toBe(5);
    expect(readingMinutes("")).toBe(1);
    const rss = blogRss(
      { business: "A & B", timezone: "Asia/Kolkata", categories: [], total: 1, page: 1, pageSize: 12, posts: [{ slug: "hi", title: "<Hi>", excerpt: "x", coverImageUrl: null, categories: ["News"], publishedAt: "2026-12-01T00:00:00Z" }] },
      "https://a.test/blog",
    );
    expect(rss).toContain("<title>A &amp; B blog</title>");
    expect(rss).toContain("<title>&lt;Hi&gt;</title><link>https://a.test/blog/hi</link>");
    expect(rss).toContain("<category>News</category>");
  });
});

describe("blog posts", () => {
  let t: TestDb;
  let owner: string;
  let writer: string;
  let agencyId: string;
  let sub: string;
  const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    writer = await t.createUser("writer@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Coach" }));
    await t.admin.insert(subAccountMembers).values({ subAccountId: sub, agencyId, userId: writer, role: "user", modules: ["funnels"] });
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("writes, schedules, publishes, unpublishes and deletes; visitors see live posts", async () => {
    const scope = { agencyId, subAccountId: sub, userId: writer };
    const a = await as(writer, (tx) => createBlogPost(tx, scope, { title: "Grow your list", body: "Hello **world**", categories: "Email, Growth" }));
    const b = await as(writer, (tx) => createBlogPost(tx, scope, { title: "Grow your list" }));
    expect([a!.slug, b!.slug]).toEqual(["grow-your-list", "grow-your-list-2"]);
    await expect(as(writer, (tx) => updateBlogPost(tx, sub, b!.id, { slug: "grow-your-list" }))).rejects.toThrow(/already uses that web address/);
    await expect(as(writer, (tx) => createBlogPost(tx, scope, { title: "x", coverImageUrl: "http://x.test/a.png" }))).rejects.toThrow(/https/);
    await expect(as(writer, (tx) => publishBlogPost(tx, sub, b!.id))).rejects.toThrow(/Write the post/);

    // Scheduled: not on the blog yet.
    await as(writer, (tx) => publishBlogPost(tx, sub, a!.id, new Date(Date.now() + 3_600_000)));
    const scheduled = await as(writer, (tx) => getBlogPost(tx, sub, a!.id));
    expect(blogPostState(scheduled!)).toBe("scheduled");
    expect(await withAnon(t.admin, (tx) => publicBlogIndex(tx, sub))).toBeNull();
    // Unscheduling forgets the future time; publishing then goes live now.
    await as(writer, (tx) => unpublishBlogPost(tx, sub, a!.id));
    expect((await as(writer, (tx) => getBlogPost(tx, sub, a!.id)))!.publishedAt).toBeNull();
    await as(writer, (tx) => publishBlogPost(tx, sub, a!.id));
    const live = await as(writer, (tx) => getBlogPost(tx, sub, a!.id));
    expect(blogPostState(live!)).toBe("live");

    const index = await withAnon(t.admin, (tx) => publicBlogIndex(tx, sub, { category: "growth" }));
    expect(index).toMatchObject({ business: "Coach", total: 1, categories: ["Email", "Growth"], posts: [{ slug: "grow-your-list", title: "Grow your list" }] });
    expect((await withAnon(t.admin, (tx) => publicBlogPost(tx, sub, "grow-your-list")))!.post.body).toBe("Hello **world**");
    expect(await withAnon(t.admin, (tx) => publicBlogPost(tx, sub, "grow-your-list-2"))).toBeNull();
    expect(await withAnon(t.admin, (tx) => publicBlogPost(tx, sub, "../etc"))).toBeNull();

    // Taken offline and back: keeps its date.
    await as(writer, (tx) => unpublishBlogPost(tx, sub, a!.id));
    expect(await withAnon(t.admin, (tx) => publicBlogPost(tx, sub, "grow-your-list"))).toBeNull();
    await as(writer, (tx) => publishBlogPost(tx, sub, a!.id));
    expect(+(await as(writer, (tx) => getBlogPost(tx, sub, a!.id)))!.publishedAt!).toBe(+live!.publishedAt!);

    // Team members can't delete (funnels.delete is a sensitive permission); admins can.
    await expect(as(writer, (tx) => deleteBlogPost(tx, sub, b!.id))).rejects.toThrow();
    await as(owner, (tx) => deleteBlogPost(tx, sub, b!.id));
    expect((await as(owner, (tx) => listBlogPosts(tx, sub))).map((p) => p.id)).toEqual([a!.id]);
  });
});
