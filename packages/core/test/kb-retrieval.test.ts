import { platformAdmins, withService, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  appOverview,
  builtInKbArticles,
  createAgency,
  createKbArticle,
  createSubAccount,
  expandQuestion,
  findSupportSources,
  rankKbArticles,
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
    expect((await top("How do I create a new funnel?"))[0]).toBe("create-a-funnel");
    expect(await top("How do I create a new funnel?")).toContain("funnels-and-websites");
    expect((await top("How can I combine two records for the same customer?"))[0]).toBe("contacts");
    expect((await top("how do I build a landing page")).slice(0, 2)).toEqual(expect.arrayContaining(["funnels-and-websites"]));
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

  it("passes up to 5 articles to the model, each whole (never cut), so the steps are there", async () => {
    const funnel = await as(owner, (tx) => findSupportSources(tx, "How do I create a new funnel?", ["account"]));
    expect(funnel.length).toBeGreaterThan(1);
    expect(funnel.length).toBeLessThanOrEqual(5);
    expect(funnel[0]!.slug).toBe("create-a-funnel");
    const builtIn = new Map(builtInKbArticles().map((a) => [a.slug, a]));
    for (const s of funnel) expect(s.text.endsWith(builtIn.get(s.slug)!.bodyMd)).toBe(true); // the full body
    const text = funnel.map((s) => s.text).join("\n");
    expect(text).toContain("Click **Create funnel**");
    expect(text).toContain("ChatGPT, Claude, Grok and others");
    expect(text).toContain("Click **Add section**");
    const merge = await as(owner, (tx) => findSupportSources(tx, "How can I combine two records for the same customer?", ["account"]));
    expect(merge[0]!.slug).toBe("contacts");
    expect(merge[0]!.text).toBe(`${builtIn.get("contacts")!.summary}\n\n${builtIn.get("contacts")!.bodyMd}`);
    expect(merge[0]!.text).toContain("pick the **Contact to keep** and click **Merge**");
    for (const q of ["How do I create a new funnel?", "connect my domain", "send a whatsapp broadcast to a tag"]) {
      const found = await as(owner, (tx) => findSupportSources(tx, q, ["agency", "account"]));
      expect(found.reduce((n, s) => n + s.text.length, 0)).toBeLessThan(125_000); // fewer articles, not shorter ones
    }
  });

  it("the chat sends those articles and the app overview to the model and tells it to answer step by step", async () => {
    const model = vi.fn<SupportModel>(async () => ({ reply: "Open Funnels and click Create funnel.", articleSlugs: ["create-a-funnel"], confident: true, handoff: false }));
    const turn = await supportChatTurn(
      { asUser: (fn) => as(owner, fn), service: (fn) => withService(t.admin, fn), userId: owner, model },
      { scope: { agencyId, subAccountId: subId }, message: "How do I create a new funnel?" },
    );
    const system = model.mock.calls[0]?.[0].system ?? "";
    expect(system).toContain('slug="create-a-funnel"');
    expect(system).toContain("Click **Create funnel**");
    expect(system).toContain("numbered list");
    expect(system).toContain("App overview");
    expect(system).toContain("- Contacts (/help/contacts):");
    expect(system).toContain("create_funnel_from_template");
    expect(turn).toMatchObject({ status: "bot", answer: { confident: true }, articles: [{ slug: "create-a-funnel", title: "Create a new funnel (three ways)" }] });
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

  it("sums up every article for the audience with its MCP tools", () => {
    const account = appOverview(["account"]);
    expect(account).toContain("- Create a new funnel (three ways) (/help/create-a-funnel):");
    expect(account).toMatch(/- Contacts \(\/help\/contacts\):[^\n]*MCP tools: [^\n]*search_contacts/);
    expect(account).not.toContain("(/help/agency-getting-started)");
    expect(account).not.toMatch(/MCP tools:[^\n]*\b(product_id|send_at|template_id|as_ticket)\b/);
    expect(appOverview(["agency", "account"])).toContain("(/help/agency-getting-started)");
    expect(account.length).toBeLessThan(30_000);
  });
});
