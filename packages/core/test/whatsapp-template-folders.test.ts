import { subAccountMembers, whatsappTemplates, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createSubAccount,
  createTemplateFolder,
  deleteTemplateFolder,
  listTemplateFolders,
  listTemplates,
  moveTemplateFolder,
  moveTemplatesIntoFolder,
  renameTemplateFolder,
  saveTemplateDraft,
  templateFolderByPath,
  workflowFolderLabel,
} from "../src";

// Folders on the WhatsApp templates page: nested like the Automations folders, only inside the app.
let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const draft = (name: string) => ({ name, language: "en", category: "UTILITY" as const, headerText: "", headerExample: "", body: "Hi there.", bodyExamples: [], footer: "", buttons: [] });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["conversations"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("WhatsApp template folders", () => {
  it("nest, count, rename and move; approved templates move too; only admins change them", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const offers = await as(owner, (tx) => createTemplateFolder(tx, scope, "Offers"));
    const diwali = await as(owner, (tx) => createTemplateFolder(tx, scope, " Diwali ", offers));
    await expect(as(owner, (tx) => createTemplateFolder(tx, scope, "diwali", offers))).rejects.toThrow("There's already a folder with that name here.");
    await expect(as(owner, (tx) => createTemplateFolder(tx, scope, "A/B"))).rejects.toThrow("can't contain /");
    await expect(as(staff, (tx) => createTemplateFolder(tx, scope, "Mine"))).rejects.toThrow("Only admins");

    // A new template straight into a folder; one Meta approved (its row is otherwise read-only) and one draft.
    const sale = await as(owner, (tx) => saveTemplateDraft(tx, scope, null, draft("diwali_sale"), diwali));
    const thanks = await as(owner, (tx) => saveTemplateDraft(tx, scope, null, draft("thank_you")));
    await t.admin.update(whatsappTemplates).set({ status: "approved", metaId: "m1" }).where(eq(whatsappTemplates.id, thanks));
    const folderOf = async (id: string) => (await as(owner, (tx) => listTemplates(tx, subAccountId))).find((x) => x.id === id)!.folderId;
    expect(await folderOf(sale)).toBe(diwali);
    expect(await folderOf(thanks)).toBeNull();

    expect(await as(owner, (tx) => moveTemplatesIntoFolder(tx, subAccountId, [thanks], offers))).toBe(1);
    expect(await folderOf(thanks)).toBe(offers);
    // Moving keeps Meta's review result.
    expect((await as(owner, (tx) => listTemplates(tx, subAccountId))).find((x) => x.id === thanks)).toMatchObject({ status: "approved", metaId: "m1" });
    await expect(as(staff, (tx) => moveTemplatesIntoFolder(tx, subAccountId, [thanks], null))).rejects.toThrow("Only admins");
    expect(await folderOf(thanks)).toBe(offers);
    // Not into another account's folder.
    const elsewhere = await as(owner, (tx) => createTemplateFolder(tx, { ...scope, subAccountId: otherSub }, "Elsewhere"));
    await expect(as(owner, (tx) => moveTemplatesIntoFolder(tx, subAccountId, [thanks], elsewhere))).rejects.toThrow("Folder not found");
    await expect(as(owner, (tx) => tx.execute(sql`select app.wa_template_set_folder(${subAccountId}::uuid, ${`{${thanks}}`}::uuid[], ${elsewhere}::uuid)`))).rejects.toThrow();

    let folders = await as(owner, (tx) => listTemplateFolders(tx, subAccountId));
    expect(folders.find((f) => f.id === offers)).toMatchObject({ count: 1, total: 2 });
    expect(folders.find((f) => f.id === diwali)).toMatchObject({ count: 1, total: 1 });
    expect(workflowFolderLabel(folders, diwali)).toBe("Offers / Diwali");
    // Staff (conversations) see the folders but can't change them.
    expect((await as(staff, (tx) => listTemplateFolders(tx, subAccountId))).map((f) => f.name).sort()).toEqual(["Diwali", "Offers"]);
    await expect(as(staff, (tx) => renameTemplateFolder(tx, subAccountId, diwali, "Mine"))).rejects.toThrow("Only admins");

    await as(owner, (tx) => renameTemplateFolder(tx, subAccountId, diwali, "Festive"));
    await expect(as(owner, (tx) => moveTemplateFolder(tx, subAccountId, offers, diwali))).rejects.toThrow("can't go inside itself");
    await as(owner, (tx) => moveTemplateFolder(tx, subAccountId, diwali, null));
    folders = await as(owner, (tx) => listTemplateFolders(tx, subAccountId));
    expect(folders.find((f) => f.id === diwali)).toMatchObject({ name: "Festive", parentId: null });

    // Paths: found case-insensitively, missing ones made.
    expect(await as(owner, (tx) => templateFolderByPath(tx, scope, "offers"))).toBe(offers);
    const deep = await as(owner, (tx) => templateFolderByPath(tx, scope, "Offers / New year"));
    expect(workflowFolderLabel(await as(owner, (tx) => listTemplateFolders(tx, subAccountId)), deep)).toBe("Offers / New year");
    await expect(as(owner, (tx) => templateFolderByPath(tx, scope, "Nope", false))).rejects.toThrow('no folder "Nope"');
  });

  it("deleting a folder keeps its templates and subfolders: they move up, a clashing name gets (2)", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const top = await as(owner, (tx) => createTemplateFolder(tx, scope, "Reminders"));
    const archive = await as(owner, (tx) => createTemplateFolder(tx, scope, "Archive", top));
    const mid = await as(owner, (tx) => createTemplateFolder(tx, scope, "Classes", top));
    const sub = await as(owner, (tx) => createTemplateFolder(tx, scope, "Archive", mid));
    const a = await as(owner, (tx) => saveTemplateDraft(tx, scope, null, draft("class_tomorrow"), mid));
    const b = await as(owner, (tx) => saveTemplateDraft(tx, scope, null, draft("class_now")));
    await t.admin.update(whatsappTemplates).set({ status: "approved" }).where(eq(whatsappTemplates.id, b));
    await as(owner, (tx) => moveTemplatesIntoFolder(tx, subAccountId, [b], mid));

    await expect(as(staff, (tx) => deleteTemplateFolder(tx, subAccountId, mid))).rejects.toThrow("Only admins");
    expect(await as(owner, (tx) => deleteTemplateFolder(tx, subAccountId, mid))).toBe(2);
    const folderOf = async (id: string) => (await as(owner, (tx) => listTemplates(tx, subAccountId))).find((x) => x.id === id)!.folderId;
    expect([await folderOf(a), await folderOf(b)]).toEqual([top, top]);
    let folders = await as(owner, (tx) => listTemplateFolders(tx, subAccountId));
    expect(folders.find((f) => f.id === mid)).toBeUndefined();
    expect(folders.find((f) => f.id === archive)).toMatchObject({ parentId: top, name: "Archive" });
    expect(folders.find((f) => f.id === sub)).toMatchObject({ parentId: top, name: "Archive (2)" });

    // A top-level folder: everything goes to the top level.
    expect(await as(owner, (tx) => deleteTemplateFolder(tx, subAccountId, top))).toBe(2);
    expect([await folderOf(a), await folderOf(b)]).toEqual([null, null]);
    folders = await as(owner, (tx) => listTemplateFolders(tx, subAccountId));
    expect(folders.filter((f) => f.id === archive || f.id === sub).map((f) => f.parentId)).toEqual([null, null]);
  });
});
