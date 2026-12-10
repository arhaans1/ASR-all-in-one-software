import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addFunnelStep, createAgency, createHtmlPage, createSubAccount, getFunnel, getFunnelLook, getPage, instantiateFunnelTemplate, setFunnelLook } from "../src";

process.env.APP_URL = "https://crm.example.test";

describe("funnel look", () => {
  let t: TestDb;
  let owner: string;
  let outsider: string;
  let agencyId: string;
  let subAccountId: string;
  let funnelId: string;
  const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
  const scope = () => ({ agencyId, subAccountId, userId: owner });

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    outsider = await t.createUser("outsider@example.com");
    agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
    funnelId = (await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "free_webinar", name: "June class" }))).id;
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("sets the colour, style and fonts on every section page, keeps HTML pages and clears fonts", async () => {
    const html = await as((tx) => createHtmlPage(tx, scope(), { title: "Site", html: "<!doctype html><title>x</title>" }));
    await as((tx) => addFunnelStep(tx, scope(), funnelId, { kind: "existing_page", pageId: html.id }));
    const before = await as((tx) => getFunnelLook(tx, subAccountId, funnelId));
    expect(before.htmlPages).toBe(1);
    expect(before.sectionPages).toBeGreaterThan(1);
    expect(before.theme).toMatchObject({ style: expect.any(String) });

    const res = await as((tx) => setFunnelLook(tx, subAccountId, funnelId, { primaryColor: "#AA3366", style: "dark", headingFont: " Playfair Display ", bodyFont: "Poppins" }));
    expect(res).toMatchObject({ updated: before.sectionPages, skipped: 1 });
    expect(res.forms).toBeGreaterThan(0);
    const f = (await as((tx) => getFunnel(tx, subAccountId, funnelId)))!;
    for (const s of f.steps.filter((x) => x.pageId && x.pageId !== html.id)) {
      const p = (await as((tx) => getPage(tx, subAccountId, s.pageId!)))!;
      expect(p.content.theme).toMatchObject({ primaryColor: "#aa3366", style: "dark", headingFont: "Playfair Display", bodyFont: "Poppins" });
      expect(p.liveInSync).toBe(false);
    }
    expect(((await as((tx) => getPage(tx, subAccountId, html.id)))!.content as { html?: string }).html).toContain("<title>x</title>");

    // Omitted fields are kept; null and "" clear a font.
    await as((tx) => setFunnelLook(tx, subAccountId, funnelId, { font: "serif", headingFont: null, bodyFont: "" }));
    const after = await as((tx) => getFunnelLook(tx, subAccountId, funnelId));
    expect(after.theme).toMatchObject({ primaryColor: "#aa3366", style: "dark", font: "serif" });
    expect(after.theme).not.toHaveProperty("headingFont");
    expect(after.theme).not.toHaveProperty("bodyFont");
  });

  it("refuses bad values, missing funnels and people outside the account", async () => {
    await expect(as((tx) => setFunnelLook(tx, subAccountId, funnelId, { primaryColor: "red" }))).rejects.toThrow();
    await expect(as((tx) => setFunnelLook(tx, subAccountId, funnelId, { bodyFont: "Inter; x" }))).rejects.toThrow();
    await expect(as((tx) => setFunnelLook(tx, subAccountId, "00000000-0000-4000-8000-000000000000", { style: "light" }))).rejects.toThrow("no longer exists");
    await expect(as((tx) => setFunnelLook(tx, subAccountId, funnelId, { style: "light" }), outsider)).rejects.toThrow("no longer exists");
  });
});
