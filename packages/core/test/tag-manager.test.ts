import { broadcasts, contacts, contactSmartLists, forms, workflowEnrollments, workflows, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createBroadcast,
  createContact,
  createForm,
  createSmartList,
  createSubAccount,
  createTag,
  createWorkflow,
  deleteTag,
  listTags,
  renameInJson,
  renameInList,
  renameTag,
  saveBroadcast,
  saveWorkflow,
  setWorkflowStatus,
  tagUses,
} from "../src";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const tagsOf = async (id: string) => (await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, id)))[0]!.tags;
const add = (email: string, tags: string[]) => as(owner, async (tx) => (await createContact(tx, scope(), { firstName: email.split("@")[0], email, tags })).id);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("renaming in lists and JSON", () => {
  it("swaps the tag in any case and doesn't leave two copies", () => {
    expect(renameInList(["Lead", "vip"], "lead", "Customer")).toEqual(["Customer", "vip"]);
    expect(renameInList(["lead", "customer"], "LEAD", "Customer")).toEqual(["Customer"]);
    const steps = [
      { id: "a", type: "add_tag", tag: "lead" },
      { id: "b", type: "if_else", condition: "has_tag", tag: "Lead", yes: [{ id: "c", type: "remove_tag", tag: "lead" }], no: [] },
      { id: "d", type: "send_email", subject: "lead magnet", tags: ["x"] },
    ];
    expect(renameInJson(steps, "lead", "Prospect")).toEqual([
      { id: "a", type: "add_tag", tag: "Prospect" },
      { id: "b", type: "if_else", condition: "has_tag", tag: "Prospect", yes: [{ id: "c", type: "remove_tag", tag: "Prospect" }], no: [] },
      { id: "d", type: "send_email", subject: "lead magnet", tags: ["x"] },
    ]);
  });
});

describe("tag manager", () => {
  it("renames a tag on contacts and everywhere it's used, merging into an existing tag, without firing automations", async () => {
    const a = await add("a@example.com", ["Lead", "vip"]);
    const b = await add("b@example.com", ["lead", "Customer"]);
    const c = await add("c@example.com", ["Customer"]);

    // Automations that use the tag, and one that starts when "Customer" is added (it mustn't fire on the rename).
    const uses = await as(owner, (tx) => createWorkflow(tx, scope(), "Nurture"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, uses, {
        name: "Nurture",
        trigger: { type: "tag_added", tag: "lead" },
        steps: [{ id: "s1", type: "if_else", condition: "has_tag", tag: "LEAD", field: "", value: "", yes: [{ id: "s2", type: "remove_tag", tag: "lead" }], no: [] }],
        exitOn: [],
      } as never),
    );
    const onCustomer = await as(owner, (tx) => createWorkflow(tx, scope(), "Welcome customers"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, onCustomer, { name: "Welcome customers", trigger: { type: "tag_added", tag: "Customer" }, steps: [{ id: "w", type: "add_tag", tag: "welcomed" }], exitOn: [] } as never));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, onCustomer, "active"));

    const list = await as(owner, (tx) => createSmartList(tx, scope(), "Hot", { tagsAny: ["lead", "vip"] }));
    const draft = await as(owner, (tx) => createBroadcast(tx, scope(), "Offer"));
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, draft, { name: "Offer", subject: "Hi", body: "Hi", audience: { tags: ["Lead"], excludeTags: [] } }));
    const sent = await as(owner, (tx) => createBroadcast(tx, scope(), "Old offer"));
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, sent, { name: "Old offer", subject: "Hi", body: "Hi", audience: { tags: ["lead"], excludeTags: [] } }));
    await t.admin.update(broadcasts).set({ status: "sent" }).where(eq(broadcasts.id, sent));
    const form = await as(owner, (tx) => createForm(tx, scope(), "Guide"));
    const [f] = await t.admin.select({ settings: forms.settings }).from(forms).where(eq(forms.id, form));
    await t.admin.update(forms).set({ settings: { ...f!.settings, tags: ["lead"] } }).where(eq(forms.id, form));

    const found = await as(owner, (tx) => tagUses(tx, subAccountId, "LEAD"));
    expect(found.map((u) => `${u.kind}:${u.name}`).sort()).toEqual(["automation:Nurture", "broadcast:Offer", "form:Guide", "smart_list:Hot"]);

    const result = await as(owner, (tx) => renameTag(tx, subAccountId, "lead", "Customer"));
    expect(result).toEqual({ contacts: 2, uses: 4 });
    expect(await tagsOf(a)).toEqual(["Customer", "vip"]);
    expect(await tagsOf(b)).toEqual(["Customer"]);
    expect(await tagsOf(c)).toEqual(["Customer"]);
    expect(await t.admin.$count(workflowEnrollments, eq(workflowEnrollments.workflowId, onCustomer))).toBe(0);

    const [w] = await t.admin.select().from(workflows).where(eq(workflows.id, uses));
    expect(w!.trigger).toMatchObject({ tag: "Customer" });
    expect(w!.steps).toMatchObject([{ tag: "Customer", yes: [{ tag: "Customer" }] }]);
    const [l] = await t.admin.select({ filter: contactSmartLists.filter }).from(contactSmartLists).where(eq(contactSmartLists.id, list));
    expect(l!.filter).toMatchObject({ tagsAny: ["Customer", "vip"] });
    const bs = await t.admin.select({ id: broadcasts.id, audience: broadcasts.audience }).from(broadcasts).where(eq(broadcasts.subAccountId, subAccountId));
    expect(bs.find((x) => x.id === draft)!.audience.tags).toEqual(["Customer"]);
    expect(bs.find((x) => x.id === sent)!.audience.tags).toEqual(["lead"]); // already sent: left as history
    const [f2] = await t.admin.select({ settings: forms.settings }).from(forms).where(eq(forms.id, form));
    expect(f2!.settings).toMatchObject({ tags: ["Customer"] });

    // Changing only the case.
    await as(owner, (tx) => renameTag(tx, subAccountId, "vip", "VIP"));
    expect(await tagsOf(a)).toEqual(["Customer", "VIP"]);
    expect((await as(owner, (tx) => listTags(tx, subAccountId))).map((x) => [x.tag, x.count])).toEqual([
      ["Customer", 3],
      ["VIP", 1],
    ]);
  });

  it("deletes a tag from every contact without firing 'tag removed'", async () => {
    const d = await add("d@example.com", ["Webinar", "keep"]);
    const e = await add("e@example.com", ["webinar"]);
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "On removal"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "On removal", trigger: { type: "tag_removed", tag: "webinar" }, steps: [{ id: "x", type: "add_tag", tag: "gone" }], exitOn: [] } as never));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    expect(await as(owner, (tx) => deleteTag(tx, subAccountId, "WEBINAR"))).toBe(2);
    expect(await tagsOf(d)).toEqual(["keep"]);
    expect(await tagsOf(e)).toEqual([]);
    expect(await t.admin.$count(workflowEnrollments, eq(workflowEnrollments.workflowId, wf))).toBe(0);
    await expect(as(owner, (tx) => deleteTag(tx, subAccountId, "webinar"))).rejects.toThrow(/There's no tag/);
    // Automations still fire for ordinary tag changes afterwards in the same transaction.
    const fired = await as(owner, async (tx) => {
      await deleteTag(tx, subAccountId, "keep");
      await tx.update(contacts).set({ tags: ["webinar"] }).where(eq(contacts.id, e));
      await tx.update(contacts).set({ tags: [] }).where(eq(contacts.id, e));
      return true;
    });
    expect(fired).toBe(true);
    expect(await t.admin.$count(workflowEnrollments, eq(workflowEnrollments.workflowId, wf))).toBe(1);
  });

  it("changes nothing in someone else's account", async () => {
    const z = await add("z@example.com", ["private"]);
    expect(await as(outsider, (tx) => renameTag(tx, subAccountId, "private", "public"))).toEqual({ contacts: 0, uses: 0 });
    await expect(as(outsider, (tx) => deleteTag(tx, subAccountId, "private"))).rejects.toThrow(/There's no tag/);
    expect(await as(outsider, (tx) => tagUses(tx, subAccountId, "private"))).toEqual([]);
    expect(await tagsOf(z)).toEqual(["private"]);
  });

  it("lists a tag before any contact has it; renaming and deleting include listed tags", async () => {
    expect(await as(owner, (tx) => createTag(tx, scope(), "  Spring Sale "))).toEqual({ tag: "Spring Sale", created: true });
    expect(await as(owner, (tx) => createTag(tx, scope(), "spring sale"))).toEqual({ tag: "Spring Sale", created: false });
    const tags = async () => Object.fromEntries((await as(owner, (tx) => listTags(tx, subAccountId))).map((x) => [x.tag, x.count]));
    expect((await tags())["Spring Sale"]).toBe(0);
    // A tag a contact already has isn't listed twice.
    await add("o@example.com", ["Onboarded"]);
    expect(await as(owner, (tx) => createTag(tx, scope(), "onboarded"))).toEqual({ tag: "Onboarded", created: false });
    expect((await tags())["Onboarded"]).toBe(1);
    // Renaming moves the listed tag; renaming into a listed tag merges the two.
    expect(await as(owner, (tx) => renameTag(tx, subAccountId, "spring sale", "Summer Sale"))).toEqual({ contacts: 0, uses: 0 });
    await as(owner, (tx) => createTag(tx, scope(), "Autumn"));
    await as(owner, (tx) => renameTag(tx, subAccountId, "Autumn", "summer sale"));
    let now = await tags();
    expect([now["Spring Sale"], now["Autumn"], now["Summer Sale"]]).toEqual([undefined, undefined, 0]);
    // Deleting a listed tag no contact has takes it off the list.
    expect(await as(owner, (tx) => deleteTag(tx, subAccountId, "SUMMER SALE"))).toBe(0);
    now = await tags();
    expect(now["Summer Sale"]).toBeUndefined();
    // Someone outside the account can't list a tag in it.
    await expect(as(outsider, (tx) => createTag(tx, { agencyId, subAccountId, userId: outsider }, "Mine"))).rejects.toThrow();
  });
});
