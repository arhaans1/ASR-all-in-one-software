import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createPage, createSubAccount, getFunnel, instantiateFunnelTemplate, pageFunnelStep } from "../src";

process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("pageFunnelStep", () => {
  it("names the funnel step a page is, null for a loose page, and nothing for people outside the account", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope, { type: "lead_magnet", name: "Free guide" }));
    const f = (await as((tx) => getFunnel(tx, subAccountId, id)))!;
    const s = f.steps.find((x) => x.pageId)!;
    expect(await as((tx) => pageFunnelStep(tx, subAccountId, s.pageId!))).toEqual({ funnelId: id, funnel: "Free guide", step: s.name });

    const loose = await as((tx) => createPage(tx, scope, { title: "About", content: { theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [] } as never }));
    expect(await as((tx) => pageFunnelStep(tx, subAccountId, loose.id))).toBeNull();
    expect(await as((tx) => pageFunnelStep(tx, subAccountId, s.pageId!), outsider)).toBeNull();
  });
});
