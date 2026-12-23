import { beforeEach, describe, expect, it, vi } from "vitest";

// Smart list, trigger link and chat widget tools, with the core database functions replaced: module and admin checks,
// how the connector's filters become stored filters, and what gets saved.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const LIST = "22222222-2222-4333-8444-555555555555";
const LINK = "33333333-2222-4333-8444-555555555555";
const CHAT = "44444444-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
let widget: { id: string; settings: Record<string, unknown> } | null = null;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    listSmartLists: async () => [{ id: LIST, name: "Hot leads", filter: { tagsAll: ["hot"] }, count: 3 }],
    getSmartList: async (_tx: unknown, _sub: string, id: string) => (id === LIST ? { id: LIST, name: "Hot leads", filter: { tagsAll: ["hot"], fields: [{ key: "city", op: "is", value: "Pune" }] }, count: 0 } : null),
    createSmartList: async (_tx: unknown, scope: { subAccountId: string }, name: string, filter: unknown) => (calls.push(["createList", scope.subAccountId, name, filter]), LIST),
    updateSmartList: async (_tx: unknown, sub: string, id: string, input: unknown) => void calls.push(["updateList", sub, id, input]),
    deleteSmartList: async (_tx: unknown, sub: string, id: string) => void calls.push(["deleteList", sub, id]),
    moveSmartList: async (_tx: unknown, sub: string, id: string, dir: string) => void calls.push(["moveList", sub, id, dir]),
    listContacts: async (_tx: unknown, sub: string, opts: unknown) => (calls.push(["contacts", sub, opts]), { total: 0, rows: [] }),
    listTriggerLinks: async () => [{ id: LINK, name: "Webinar", slug: "webinar", destinationUrl: "https://example.com/w", clicks: 4, people: 2 }],
    createTriggerLink: async (_tx: unknown, _scope: unknown, input: unknown) => (calls.push(["createLink", input]), { id: LINK, slug: "offer" }),
    deleteTriggerLink: async (_tx: unknown, sub: string, id: string) => void calls.push(["deleteLink", sub, id]),
    getChatWidget: async () => widget,
    findDuplicateGroups: async () => [{ reason: "phone", key: "9810000001", contacts: [{ id: LIST }, { id: LINK }] }],
    getContact: async (_tx: unknown, _sub: string, id: string) => (id === LIST || id === LINK ? { id } : null),
    contactActivityCounts: async () => ({ message: 1, call: 0, note: 0, task: 0, appointment: 0, deal: 0, payment: 0, form: 0, automation: 0 }),
    contactActivity: async (_tx: unknown, _sub: string, _id: string, opts: unknown) => (
      calls.push(["activity", opts]), [{ id: "m", kind: "message", at: new Date("2026-12-01T00:00:00Z"), title: "Email received: Hi", detail: "Hello", by: null, href: "/conversations?c=x" },
        { id: "s1", kind: "form", at: new Date("2026-11-30T00:00:00Z"), title: "Filled in Quiz", detail: null, by: null, href: "/forms/f9/submissions/s1", formId: "f9", disqualified: false,
          answers: [{ label: "Budget?", value: "Under 50k" }, { label: "Sign here", value: "sig:v1:M0 0", signature: true }, { label: "CV", value: "cv.pdf", files: [{ name: "cv.pdf", path: "a/b/cv.pdf", size: 10 }] }] }]
    ),
    listCustomFields: async () => [{ id: "f1", key: "budget", label: "Budget", type: "number", options: [] }],
    listCustomFieldGroups: async () => [{ id: "g1", object: "contact", name: "Money", position: 0, kind: "custom", systemKey: null }],
    createCustomField: async (_tx: unknown, _scope: unknown, input: { label: string }) => (calls.push(["createField", input.label]), "f1"),
    createCustomFieldGroup: async (_tx: unknown, _scope: unknown, input: { name: string }) => (calls.push(["createGroup", input.name]), "g2"),
    renameCustomFieldGroup: async (_tx: unknown, _sub: string, id: string, name: string) => void calls.push(["renameGroup", id, name]),
    moveCustomFieldGroup: async (_tx: unknown, _sub: string, _o: string, id: string, dir: string) => void calls.push(["moveGroup", id, dir]),
    deleteCustomFieldGroup: async (_tx: unknown, _sub: string, id: string) => void calls.push(["deleteGroup", id]),
    moveCustomFields: async (_tx: unknown, _sub: string, ids: string[], group: string | null) => void calls.push(["moveFields", ids, group]),
    mergeContacts: async (_tx: unknown, keep: string, ids: string[]) => (calls.push(["merge", keep, ids]), ids.length),
    tagUses: async () => [{ kind: "automation", id: "w", name: "Welcome" }],
    renameTag: async (_tx: unknown, sub: string, from: string, to: string) => (calls.push(["renameTag", sub, from, to]), { contacts: 3, uses: 1 }),
    deleteTag: async (_tx: unknown, sub: string, tag: string) => (calls.push(["deleteTag", sub, tag]), 3),
    createTag: async (_tx: unknown, scope: { subAccountId: string; userId: string }, name: string) => (calls.push(["createTag", scope.subAccountId, scope.userId, name]), { tag: name, created: true }),
    saveChatWidget: async (_tx: unknown, _scope: unknown, input: unknown) => (calls.push(["saveChat", real.chatWidgetInput.parse(input)]), CHAT),
  };
});

const { listTools } = await import("../src/lib/mcp/tools-lists");
const { crmTools } = await import("../src/lib/mcp/tools-crm");

function setup(level = "admin", modules: string[] = ["contacts", "automations", "conversations"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  listTools(tool, ctx as never);
  crmTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP smart list tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("lists them with a link that opens the list", async () => {
    const out = (await setup()("list_smart_lists")({})) as { url: string; count: number }[];
    expect(out[0]).toMatchObject({ count: 3, url: `https://crm.example.test/s/${SUB}/contacts?list=${LIST}` });
  });

  it("saves the connector's filters in the stored shape", async () => {
    await setup()("save_smart_list")({
      name: "Pune, no deal",
      filter: { tags_any: ["lead", "vip"], created_within_days: 30, emailable: true, field_conditions: [{ key: "city", op: "is", value: "Pune" }], deal: { none: true } },
    });
    expect(calls[0]).toEqual([
      "createList",
      SUB,
      "Pune, no deal",
      { tagsAny: ["lead", "vip"], createdWithinDays: 30, emailable: true, fields: [{ key: "city", op: "is", value: "Pune" }], deal: { none: true } },
    ]);
  });

  it("renames a list, refuses unknown ids and bad filters", async () => {
    const run = setup()("save_smart_list");
    await run({ smart_list_id: LIST, name: "Hottest" });
    expect(calls[0]).toEqual(["updateList", SUB, LIST, { name: "Hottest", filter: undefined }]);
    await expect(run({ smart_list_id: "99999999-2222-4333-8444-555555555555", name: "x" })).rejects.toThrow(/No smart list/);
    await expect(run({ name: "x" })).rejects.toThrow(/needs a name and a filter/);
    await expect(run({ name: "x", filter: { owner: "someone" } })).rejects.toThrow(/Filter owner/);
  });

  it("moves a list up or down without touching its name or filter", async () => {
    const run = setup()("save_smart_list");
    await run({ smart_list_id: LIST, move: "up" });
    expect(calls).toEqual([["moveList", SUB, LIST, "up"]]);
    await expect(run({ name: "x", move: "down" })).rejects.toThrow(/move needs smart_list_id/);
  });

  it("needs Contacts", async () => {
    await expect(setup("admin", ["automations"])("list_smart_lists")({})).rejects.toThrow(/Contacts isn't turned on/);
  });

  it("search_contacts starts from a smart list's filters", async () => {
    await setup()("search_contacts")({ smart_list_id: LIST, field_conditions: [{ key: "source", op: "is", value: "Meta" }], limit: 25, offset: 0 });
    expect(calls[0]).toEqual([
      "contacts",
      SUB,
      expect.objectContaining({ tagsAll: ["hot"], fields: [{ key: "city", op: "is", value: "Pune" }, { key: "source", op: "is", value: "Meta" }], limit: 25 }),
    ]);
    await expect(setup()("search_contacts")({ smart_list_id: LINK, limit: 25, offset: 0 })).rejects.toThrow(/No smart list/);
  });
});

describe("MCP trigger link tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("lists links with their merge tag", async () => {
    const out = (await setup()("list_trigger_links")({})) as { links: { mergeTag: string; clicks: number }[] };
    expect(out.links[0]).toMatchObject({ mergeTag: "{{trigger_link.webinar}}", clicks: 4 });
  });

  it("creates and deletes for admins only", async () => {
    const out = await setup()("create_trigger_link")({ name: "Offer", destination_url: "https://example.com/offer" });
    expect(out).toMatchObject({ mergeTag: "{{trigger_link.offer}}" });
    expect(calls[0]).toEqual(["createLink", { name: "Offer", destinationUrl: "https://example.com/offer", slug: "" }]);
    await expect(setup("user")("create_trigger_link")({ name: "x", destination_url: "https://example.com" })).rejects.toThrow(/Only admins/);
    await expect(setup("user")("delete_trigger_link")({ link_id: LINK })).rejects.toThrow(/Only admins/);
    await expect(setup("admin", ["contacts"])("list_trigger_links")({})).rejects.toThrow(/Automations isn't turned on/);
  });
});

describe("MCP chat widget tools", () => {
  beforeEach(() => {
    calls.length = 0;
    widget = null;
  });

  it("sets it up, then changes only what's passed", async () => {
    expect(await setup()("get_chat_widget")({})).toMatchObject({ widget: null });
    const out = (await setup()("update_chat_widget")({ title: "Chat with us", hours: { on: true, days: ["mon", "tue"] } })) as { embedCode: string };
    expect(out.embedCode).toContain(`data-chat="${CHAT}"`);
    expect(calls[0]![1]).toMatchObject({ enabled: true, title: "Chat with us", hours: { on: true, days: ["mon", "tue"], from: "10:00", to: "19:00" }, position: "right" });

    widget = { id: CHAT, settings: calls[0]![1] as Record<string, unknown> };
    await setup()("update_chat_widget")({ position: "left", hours: { on: true, to: "18:00" } });
    expect(calls[1]![1]).toMatchObject({ title: "Chat with us", position: "left", hours: { on: true, days: ["mon", "tue"], from: "10:00", to: "18:00" } });
    expect(await setup()("get_chat_widget")({})).toMatchObject({ widget: { title: "Chat with us", embedCode: expect.stringContaining(CHAT) } });
  });

  it("needs an admin with Conversations to change it", async () => {
    await expect(setup("user")("update_chat_widget")({ title: "x" })).rejects.toThrow(/Only admins/);
    await expect(setup("admin", ["contacts"])("get_chat_widget")({})).rejects.toThrow(/Conversations & Broadcasts isn't turned on/);
  });
});

describe("MCP tag tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("shows what uses a tag, renames and deletes it for admins only", async () => {
    expect(await setup()("get_tag_uses")({ tag: "vip" })).toEqual({ uses: [{ kind: "automation", id: "w", name: "Welcome" }] });
    expect(await setup()("rename_tag")({ from: "vip", to: "VIP" })).toEqual({ contacts: 3, uses: 1 });
    expect(await setup()("delete_tag")({ tag: "old" })).toEqual({ contacts: 3 });
    expect(calls).toEqual([["renameTag", SUB, "vip", "VIP"], ["deleteTag", SUB, "old"]]);
    await expect(setup("user")("rename_tag")({ from: "a", to: "b" })).rejects.toThrow(/Only admins/);
    await expect(setup("user")("delete_tag")({ tag: "a" })).rejects.toThrow(/Only admins/);
  });

  it("create_tag adds a tag for anyone with Contacts; update_tag renames it for admins only", async () => {
    expect(await setup("user")("create_tag")({ name: "Webinar 2027" })).toEqual({ tag: "Webinar 2027", created: true });
    expect(await setup()("update_tag")({ tag: "Webinar 2027", name: "Webinar Jan" })).toEqual({ contacts: 3, uses: 1 });
    expect(calls).toEqual([["createTag", SUB, "u", "Webinar 2027"], ["renameTag", SUB, "Webinar 2027", "Webinar Jan"]]);
    await expect(setup("user")("update_tag")({ tag: "a", name: "b" })).rejects.toThrow(/Only admins/);
    await expect(setup("admin", ["automations"])("create_tag")({ name: "x" })).rejects.toThrow(/Contacts isn't turned on/);
  });
});

describe("MCP duplicate contact tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("finds groups and merges only contacts in this account", async () => {
    expect(await setup()("find_duplicate_contacts")({})).toMatchObject({ groups: [{ reason: "phone" }], url: `https://crm.example.test/s/${SUB}/contacts/duplicates` });
    expect(await setup()("merge_contacts")({ keep_id: LIST, merge_ids: [LINK] })).toMatchObject({ merged: 1, kept: LIST });
    expect(calls).toEqual([["merge", LIST, [LINK]]]);
    await expect(setup()("merge_contacts")({ keep_id: LIST, merge_ids: [CHAT] })).rejects.toThrow(/No contact with id/);
    expect(calls).toHaveLength(1);
  });
});

describe("MCP contact activity", () => {
  beforeEach(() => void (calls.length = 0));

  it("returns the timeline with app links, only for contacts in the account", async () => {
    const out = (await setup()("get_contact_activity")({ contact_id: LIST, kinds: ["message"], limit: 10 })) as { items: { url: string }[]; url: string; has_more: boolean; counts: Record<string, number> };
    expect(out.items[0]!.url).toBe(`https://crm.example.test/s/${SUB}/conversations?c=x`);
    expect(out.has_more).toBe(false);
    expect(out.counts.message).toBe(1);
    // Form submissions carry every answer as submitted (signatures named, files by name).
    expect(out.items[1]).toMatchObject({ kind: "form", form_id: "f9", disqualified: false, answers: [{ label: "Budget?", value: "Under 50k" }, { label: "Sign here", value: "Signed (drawn signature)" }, { label: "CV", value: "cv.pdf", files: ["cv.pdf"] }] });
    // One more than asked, to know whether there's more.
    expect(calls[0]).toEqual(["activity", { kinds: ["message"], limit: 11, before: undefined }]);
    calls.length = 0;
    await setup()("get_contact_activity")({ contact_id: LIST, limit: 1, before: "2026-12-01T00:00:00Z" });
    expect(calls[0]).toEqual(["activity", { kinds: undefined, limit: 2, before: new Date("2026-12-01T00:00:00Z") }]);
    await expect(setup()("get_contact_activity")({ contact_id: CHAT, limit: 10 })).rejects.toThrow(/No contact/);
  });
});

describe("MCP custom field groups", () => {
  beforeEach(() => void (calls.length = 0));

  it("adds, renames, moves and deletes groups, and moves fields by key", async () => {
    expect(await setup()("save_custom_field_group")({ object: "contact", name: "Clinic" })).toEqual({ id: "g2" });
    await setup()("save_custom_field_group")({ object: "contact", group_id: "g1", name: "Billing", move: "up" });
    await expect(setup()("save_custom_field_group")({ object: "contact" })).rejects.toThrow(/Give a name/);
    await setup()("delete_custom_field_group")({ group_id: "g1" });
    await setup()("move_custom_fields")({ object: "contact", field_keys: ["budget"], group_id: null });
    await expect(setup()("move_custom_fields")({ object: "contact", field_keys: ["nope"], group_id: "g1" })).rejects.toThrow(/No contact field with the key "nope"/);
    expect(calls).toEqual([["createGroup", "Clinic"], ["renameGroup", "g1", "Billing"], ["moveGroup", "g1", "up"], ["deleteGroup", "g1"], ["moveFields", ["f1"], null]]);
  });

  it("create_custom_field puts a new field under a group by name, making it if needed", async () => {
    await setup()("create_custom_field")({ object: "contact", label: "Chairs", type: "number", group: "money" }).catch(() => undefined);
    await setup()("create_custom_field")({ object: "contact", label: "Rooms", type: "number", group: "Clinic" }).catch(() => undefined);
    expect(calls.filter((c) => c[0] !== "createField")).toEqual([["moveFields", ["f1"], "g1"], ["createGroup", "Clinic"], ["moveFields", ["f1"], "g2"]]);
  });
});
