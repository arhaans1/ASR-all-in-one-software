import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createSubAccount,
  deleteEmailTemplate,
  emailDesignSchema,
  emailTemplateChoices,
  getEmailTemplate,
  listEmailTemplates,
  renderEmailHtml,
  saveEmailTemplate,
  STARTER_EMAIL_TEMPLATES,
} from "../src";

let t: TestDb;
let owner: string;
let viewer: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const design = (text: string) => ({ version: 1 as const, brandColor: "#0f766e", background: "#f4f4f7", preheader: "", blocks: [{ id: "t1", type: "text" as const, text, align: "left" as const }] });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  viewer = await t.createUser("viewer@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Life" }));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: viewer, role: "user", modules: ["contacts"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("email templates", () => {
  it("starter designs are valid and render", () => {
    expect(STARTER_EMAIL_TEMPLATES.map((s) => s.key)).toEqual(["welcome", "offer", "newsletter", "event"]);
    for (const s of STARTER_EMAIL_TEMPLATES) {
      expect(emailDesignSchema.parse(s.design)).toEqual(s.design);
      expect(renderEmailHtml(s.design)).toContain("<table");
    }
    expect(renderEmailHtml(STARTER_EMAIL_TEMPLATES[3]!.design)).toContain("<strong>When:</strong>");
  });

  it("saves, lists, updates and deletes templates; names are unique per account", async () => {
    const id = await as(owner, (tx) => saveEmailTemplate(tx, scope(), { name: "Newsletter", subject: "This month", design: design("Hello") }));
    await expect(as(owner, (tx) => saveEmailTemplate(tx, scope(), { name: "Newsletter", subject: "", design: design("Again") }))).rejects.toThrow('already a template called "Newsletter"');
    await expect(as(owner, (tx) => saveEmailTemplate(tx, scope(), { name: " ", subject: "", design: design("x") }))).rejects.toThrow("Name the template");
    await expect(as(owner, (tx) => saveEmailTemplate(tx, scope(), { name: "Bad", subject: "", design: { ...design("x"), brandColor: "red" } }))).rejects.toThrow();

    await as(owner, (tx) => saveEmailTemplate(tx, scope(), { id, name: "Monthly news", subject: "This month", design: design("Updated") }));
    const got = await as(owner, (tx) => getEmailTemplate(tx, subAccountId, id));
    expect(got).toMatchObject({ name: "Monthly news", subject: "This month", design: { blocks: [{ text: "Updated" }] } });
    expect(await as(owner, (tx) => getEmailTemplate(tx, subAccountId, "not-a-uuid"))).toBeNull();

    const choices = await as(owner, (tx) => emailTemplateChoices(tx, subAccountId));
    expect(choices.map((c) => [c.name, c.starter])).toEqual([["Monthly news", false], ["Welcome", true], ["Offer", true], ["Newsletter", true], ["Event invitation", true]]);
    expect(choices[1]!.id).toBe("starter:welcome");

    // Someone without Conversations or Automations sees none and can't save.
    expect(await as(viewer, (tx) => listEmailTemplates(tx, subAccountId))).toEqual([]);
    await expect(as(viewer, (tx) => saveEmailTemplate(tx, { ...scope(), userId: viewer }, { name: "Mine", subject: "", design: design("x") }))).rejects.toThrow("Only people who send broadcasts");
    await expect(as(viewer, (tx) => deleteEmailTemplate(tx, subAccountId, id))).rejects.toThrow("can't delete");

    await as(owner, (tx) => deleteEmailTemplate(tx, subAccountId, id));
    expect(await as(owner, (tx) => listEmailTemplates(tx, subAccountId))).toEqual([]);
    await expect(as(owner, (tx) => saveEmailTemplate(tx, scope(), { id, name: "Gone", subject: "", design: design("x") }))).rejects.toThrow("isn't there any more");
  });
});
