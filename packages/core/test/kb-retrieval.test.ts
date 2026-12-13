import { platformAdmins, withService, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  builtInKbArticles,
  createAgency,
  createKbArticle,
  createSubAccount,
  expandQuestion,
  findSupportSources,
  rankKbArticles,
  relevantExcerpt,
  supportChatTurn,
  syncKbArticles,
  type SupportModel,
} from "../src";

// The help chat's article search (docs/SUPPORT.md "Support chat") over the real built-in help articles.
let t: TestDb;
let staff: string;
let owner: string;
let agencyId: string;
let subId: string;
const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
const top = async (q: string, audiences: ("account" | "agency")[] = ["account"]) => (await as(owner, (tx) => rankKbArticles(tx, q, { audiences, limit: 5 }))).map((r) => r.slug);

beforeAll(async () => {
  t = await createTestDb();
  staff = await t.createUser("kb-staff@example.com");
  owner = await t.createUser("kb-owner@example.com");
  await t.admin.insert(platformAdmins).values({ userId: staff, role: "support" });
  await as(staff, (tx) => syncKbArticles(tx, builtInKbArticles()));
  await as(staff, (tx) =>
    createKbArticle(tx, { slug: "draft-funnels", title: "Funnel secrets", summary: "", audience: "account", area: "funnels", position: 1, bodyMd: "Funnel draft.", published: false }),
  );
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "KB Agency", slug: "kb-agency" }));
  subId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "KB Client" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("help article search for the chat", () => {
  it("finds the article by what the question is about, not by its common words", async () => {
    expect((await top("How do I create a new funnel?"))[0]).toBe("funnels-and-websites");
    expect((await top("How can I combine two records for the same customer?"))[0]).toBe("contacts");
    expect((await top("how do I build a landing page"))[0]).toBe("funnels-and-websites");
    expect((await top("send a quote to a client"))[0]).toBe("documents-and-invoices");
    expect((await top("set up a follow up sequence"))[0]).toBe("automations");
    expect((await top("whatsapp templates"))[0]).toBe("whatsapp");
    expect(await top("zebra unicorn")).toEqual([]);
    expect(await top("how do I")).toEqual([]);
  });

  it("reads published articles for the audiences only", async () => {
    const all = await top("funnel", ["account"]);
    expect(all).not.toContain("draft-funnels");
    const asStaff = (await as(staff, (tx) => rankKbArticles(tx, "funnel secrets", { audiences: ["account"], limit: 5 }))).map((r) => r.slug);
    expect(asStaff).not.toContain("draft-funnels"); // the chat never uses drafts, even for staff
    for (const slug of await top("agency billing plan", ["account"])) expect(builtInKbArticles().find((a) => a.slug === slug)?.audience).toBe("account");
  });

  it("passes up to 5 articles to the model, whole while they fit, so the steps are there", async () => {
    const funnel = await as(owner, (tx) => findSupportSources(tx, "How do I create a new funnel?", ["account"]));
    expect(funnel.length).toBeGreaterThan(0);
    expect(funnel.length).toBeLessThanOrEqual(5);
    expect(funnel[0]!.slug).toBe("funnels-and-websites");
    expect(funnel[0]!.text).toContain("Open **Funnels** and click **Create funnel**");
    const merge = await as(owner, (tx) => findSupportSources(tx, "How can I combine two records for the same customer?", ["account"]));
    expect(merge[0]!.slug).toBe("contacts");
    expect(merge[0]!.text).toContain("pick the **Contact to keep** and click **Merge**");
    expect(merge.reduce((n, s) => n + s.text.length, 0)).toBeLessThan(95_000);
  });

  it("the chat sends those articles to the model and tells it to answer step by step from them", async () => {
    const model = vi.fn<SupportModel>(async () => ({ reply: "Open Funnels and click Create funnel.", articleSlugs: ["funnels-and-websites"], confident: true, handoff: false }));
    const turn = await supportChatTurn(
      { asUser: (fn) => as(owner, fn), service: (fn) => withService(t.admin, fn), userId: owner, model },
      { scope: { agencyId, subAccountId: subId }, message: "How do I create a new funnel?" },
    );
    const system = model.mock.calls[0]?.[0].system ?? "";
    expect(system).toContain('slug="funnels-and-websites"');
    expect(system).toContain("Open **Funnels** and click **Create funnel**");
    expect(system).toContain("numbered list");
    expect(turn).toMatchObject({ status: "bot", answer: { confident: true }, articles: [{ slug: "funnels-and-websites", title: "Funnels and websites" }] });
  });
});

describe("helpers", () => {
  it("expands the person's words to the app's and drops filler", () => {
    const terms = expandQuestion("How can I combine two records for the same customer?");
    const words = terms.map((x) => x.term);
    expect(words).toEqual(expect.arrayContaining(["combine", "merge", "duplicate", "records", "contact", "customer"]));
    expect(words).not.toContain("how");
    expect(words).not.toContain("two");
    expect(terms.find((x) => x.term === "combine")!.weight).toBe(1);
    expect(terms.find((x) => x.term === "merge")!.weight).toBe(0.7);
    expect(expandQuestion("build a landing page").map((x) => x.term)).toEqual(expect.arrayContaining(["funnel", "website", "landing", "page"]));
  });

  it("keeps the opening and the sections about the question when an article is too long", () => {
    const body = ["Intro about contacts.", "## Add a contact\n" + "Type a name. ".repeat(200), "## Tags\n" + "Tags help. ".repeat(200), "## Duplicates\nPick the contact to keep and click Merge."].join("\n");
    const cut = relevantExcerpt(body, expandQuestion("combine duplicate records"), 600);
    expect(cut).toContain("Intro about contacts.");
    expect(cut).toContain("click Merge");
    expect(cut).not.toContain("Tags help.");
    expect(relevantExcerpt("short", [], 100)).toBe("short");
  });
});
