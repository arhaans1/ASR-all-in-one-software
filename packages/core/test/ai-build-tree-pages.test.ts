import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createHtmlPage, createPage, createSubAccount, upgradeBuildPagesToTree } from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

// docs/AI-BUILDER.md "Output modes": a builder-blocks build on the page builder stores the pages it made with sections
// as a page tree right away (each section a block), so Select and update_node work on them; HTML pages stay as they are.
describe("build pages made with sections", () => {
  it("are stored as a page tree with each section as a block, once", async () => {
    const hero = {
      id: "h1",
      type: "hero",
      eyebrow: "",
      heading: "Free yoga guide",
      subheading: "Ten minutes a day",
      ctaLabel: "Get it",
      ctaHref: "#form",
      secondaryCtaLabel: "",
      secondaryCtaHref: "",
      imageUrl: "",
      align: "center",
    };
    const page = await as((tx) =>
      createPage(tx, scope(), { title: "Yoga", content: { theme: { primaryColor: "#333333", style: "light", font: "sans" }, seo: { title: "Yoga", description: "" }, sections: [hero] } as never }),
    );
    const html = await as((tx) => createHtmlPage(tx, scope(), { title: "Custom", html: "<h1>Hi</h1>" }));

    expect(await as((tx) => upgradeBuildPagesToTree(tx, subAccountId, [page.id, html.id, page.id]))).toEqual([page.id]);
    const [row] = await t.admin.execute<{ content: { version?: number; root?: { type: string; props: Record<string, unknown> }[] } }>(sql`select content from pages where id = ${page.id}`);
    expect(row!.content.version).toBe(2);
    expect(JSON.stringify(row!.content.root)).toContain("Free yoga guide");
    const [kept] = await t.admin.execute<{ content: { html?: string; root?: unknown } }>(sql`select content from pages where id = ${html.id}`);
    expect(kept!.content).toMatchObject({ html: "<h1>Hi</h1>" });
    expect(kept!.content.root).toBeUndefined();

    // Already a tree: nothing to do.
    expect(await as((tx) => upgradeBuildPagesToTree(tx, subAccountId, [page.id]))).toEqual([]);
  });
});
