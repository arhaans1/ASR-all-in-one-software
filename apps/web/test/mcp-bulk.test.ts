import { beforeEach, describe, expect, it, vi } from "vitest";

// The Contacts, Deals and Inbox bulk bars as MCP tools, with the core functions replaced: which contacts a target
// picks (ids, or a tag and / or smart list), the module and admin checks, and the arguments the core functions get.
vi.mock("server-only", () => ({}));
const AG = "11111111-2222-4333-8444-555555555555";
const SUB = "33333333-2222-4333-8444-555555555555";
const U1 = "44444444-2222-4333-8444-555555555551";
const U2 = "44444444-2222-4333-8444-555555555552";
const C1 = "55555555-2222-4333-8444-555555555551";
const C2 = "55555555-2222-4333-8444-555555555552";
const LIST = "66666666-2222-4333-8444-555555555555";
const STAGE = "77777777-2222-4333-8444-555555555555";
const D1 = "88888888-2222-4333-8444-555555555551";
let level = "admin";
let modules = ["contacts", "opportunities", "conversations"];
const calls: { name: string; args: unknown[] }[] = [];
const record =
  (name: string, result: unknown) =>
  async (_tx: unknown, ...args: unknown[]) => (calls.push({ name, args }), result);
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getSmartList: async (_tx: unknown, _s: string, id: string) => (id === LIST ? { id, filter: { q: "asha", fields: [{ key: "source", op: "is", value: "Ads" }] } } : null),
    matchingContactIds: record("matchingContactIds", [C1, C2]),
    bulkSetOwner: record("bulkSetOwner", 2),
    bulkSetField: record("bulkSetField", 1),
    bulkSetDnd: record("bulkSetDnd", 2),
    bulkAddToPipeline: record("bulkAddToPipeline", 1),
    bulkDeleteContacts: record("bulkDeleteContacts", 2),
    createBroadcastForContacts: record("createBroadcastForContacts", "b1"),
    bulkUpdateOpportunities: record("bulkUpdateOpportunities", 1),
    bulkAssignDealOwner: record("bulkAssignDealOwner", 1),
    bulkTagDealContacts: record("bulkTagDealContacts", 1),
    bulkEnrollDealContacts: record("bulkEnrollDealContacts", { added: 1, contacts: 3 }),
    bulkDeleteOpportunities: record("bulkDeleteOpportunities", 1),
    bulkUpdateConversations: record("bulkUpdateConversations", 2),
    addPeopleToPortal: record("addPeopleToPortal", { contactIds: [C1, C2], created: 1 }),
  };
});
const linksTo: string[] = [];
vi.mock("@/lib/portal-link", () => ({
  emailPortalSignIn: async (_sub: string, email: string) => (linksTo.push(email), "sent"),
}));

const { bulkTools } = await import("../src/lib/mcp/tools-bulk");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: U1,
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, permissions: [], scope: { agencyId: AG, subAccountId: SUB, userId: U1 } }),
  };
  bulkTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}
const called = (name: string) => calls.filter((c) => c.name === name);

beforeEach(() => {
  calls.length = 0;
  linksTo.length = 0;
  level = "admin";
  modules = ["contacts", "opportunities", "conversations"];
});

describe("contact bulk tools", () => {
  it("uses ticked ids as given, without searching", async () => {
    const r = await setup()("bulk_set_contact_owner")({ sub_account_id: SUB, contact_ids: [C1, C1, C2], user_id: U2 });
    expect(called("matchingContactIds")).toHaveLength(0);
    expect(called("bulkSetOwner")[0]!.args).toEqual([{ agencyId: AG, subAccountId: SUB }, [C1, C2], U2]);
    expect(r).toMatchObject({ matched: 2, changed: 2 });
  });

  it("picks every contact in a smart list with a tag, the list's filters kept", async () => {
    await setup()("bulk_set_contact_field")({ sub_account_id: SUB, smart_list_id: LIST, tag: "vip", field: "source", value: "Webinar" });
    expect(called("matchingContactIds")[0]!.args).toEqual([SUB, { q: "asha", fields: [{ key: "source", op: "is", value: "Ads" }], tag: "vip" }]);
    expect(called("bulkSetField")[0]!.args).toEqual([SUB, [C1, C2], "source", "Webinar"]);
  });

  it("refuses ids and a filter together, neither, or an unknown smart list", async () => {
    const t = setup();
    await expect(t("bulk_set_contact_dnd")({ sub_account_id: SUB, contact_ids: [C1], tag: "vip", channels: ["email"], on: true })).rejects.toThrow(/either contact_ids/);
    await expect(t("bulk_set_contact_dnd")({ sub_account_id: SUB, channels: ["email"], on: true })).rejects.toThrow(/either contact_ids/);
    await expect(t("bulk_set_contact_dnd")({ sub_account_id: SUB, smart_list_id: U2, channels: ["email"], on: true })).rejects.toThrow(/No smart list/);
    expect(called("bulkSetDnd")).toHaveLength(0);
  });

  it("passes the person to Do not disturb so each change is noted", async () => {
    await setup()("bulk_set_contact_dnd")({ sub_account_id: SUB, tag: "stop", channels: ["whatsapp"], on: true });
    expect(called("bulkSetDnd")[0]!.args).toEqual([{ agencyId: AG, subAccountId: SUB, userId: U1 }, [C1, C2], ["whatsapp"], true]);
  });

  it("adds to a pipeline only with Opportunities, and reports the skipped", async () => {
    const t = setup();
    expect(await t("bulk_add_contacts_to_pipeline")({ sub_account_id: SUB, contact_ids: [C1, C2], stage_id: STAGE })).toEqual({ matched: 2, dealsAdded: 1, skipped: 1 });
    modules = ["contacts"];
    await expect(t("bulk_add_contacts_to_pipeline")({ sub_account_id: SUB, contact_ids: [C1], stage_id: STAGE })).rejects.toThrow(/Opportunities|turned on/);
  });

  it("deletes for admins only", async () => {
    const t = setup();
    level = "user";
    await expect(t("bulk_delete_contacts")({ sub_account_id: SUB, tag: "old" })).rejects.toThrow(/Only admins/);
    expect(called("bulkDeleteContacts")).toHaveLength(0);
    level = "admin";
    expect(await t("bulk_delete_contacts")({ sub_account_id: SUB, tag: "old" })).toEqual({ matched: 2, deleted: 2 });
  });

  it("makes a draft broadcast for the contacts and returns its link", async () => {
    const r = await setup()("create_broadcast_for_contacts")({ sub_account_id: SUB, contact_ids: [C1] });
    expect(r).toEqual({ broadcastId: "b1", recipients: 1, url: `https://crm.example.test/s/${SUB}/broadcasts/b1` });
  });
});

describe("deal and inbox bulk tools", () => {
  it("maps the deal change and the tag mode", async () => {
    const t = setup();
    await t("bulk_update_deals")({ sub_account_id: SUB, deal_ids: [D1], status: "lost", lost_reason: "Price" });
    expect(called("bulkUpdateOpportunities")[0]!.args).toEqual([SUB, [D1], { stageId: undefined, status: "lost", lostReason: "Price" }]);
    await t("bulk_tag_deal_contacts")({ sub_account_id: SUB, deal_ids: [D1], tag: "won", remove: true });
    expect(called("bulkTagDealContacts")[0]!.args).toEqual([SUB, [D1], "won", "remove"]);
    expect(await t("bulk_add_deal_contacts_to_automation")({ sub_account_id: SUB, deal_ids: [D1], workflow_id: U2 })).toEqual({ added: 1, contacts: 3, skipped: 2 });
  });

  it("needs Opportunities for deals", async () => {
    modules = ["contacts"];
    await expect(setup()("bulk_delete_deals")({ sub_account_id: SUB, deal_ids: [D1] })).rejects.toThrow(/Opportunities|turned on/);
    expect(called("bulkDeleteOpportunities")).toHaveLength(0);
  });

  it("assigns conversations only with user_id given, and passes plain actions through", async () => {
    const t = setup();
    await expect(t("bulk_update_conversations")({ sub_account_id: SUB, conversation_ids: [C1], action: "assign" })).rejects.toThrow(/user_id/);
    await t("bulk_update_conversations")({ sub_account_id: SUB, conversation_ids: [C1], action: "assign", user_id: null });
    await t("bulk_update_conversations")({ sub_account_id: SUB, conversation_ids: [C1, C2], action: "close" });
    expect(called("bulkUpdateConversations").map((c) => c.args)).toEqual([
      [SUB, [C1], { action: "assign", userId: null }],
      [SUB, [C1, C2], { action: "close" }],
    ]);
  });
});

describe("Members & access tools", () => {
  const COURSE = "99999999-2222-4333-8444-555555555551";
  const GROUP = "99999999-2222-4333-8444-555555555552";

  it("adds people once each by lowercased email, and sends links only when asked", async () => {
    modules = ["courses", "community"];
    const add = setup()("add_people_to_portal");
    const people = [{ email: "Asha@Example.com", name: "Asha K" }, { email: "asha@example.com" }, { email: "ravi@example.com" }];
    const r = await add({ sub_account_id: SUB, people, course_id: COURSE, community_id: GROUP, send_links: false });
    expect(called("addPeopleToPortal")[0]!.args).toEqual([
      { agencyId: AG, subAccountId: SUB },
      [
        { email: "asha@example.com", name: "Asha K" },
        { email: "ravi@example.com", name: "" },
      ],
      { courseId: COURSE, communityId: GROUP },
    ]);
    expect(r).toMatchObject({ added: 2, newContacts: 1, linksSent: null });
    expect(linksTo).toEqual([]);
    await add({ sub_account_id: SUB, people, course_id: COURSE, send_links: true });
    expect(linksTo).toEqual(["asha@example.com", "ravi@example.com"]);
  });

  it("needs a target and the module for it", async () => {
    modules = ["community"];
    const add = setup()("add_people_to_portal");
    await expect(add({ sub_account_id: SUB, people: [{ email: "a@b.co" }], send_links: false })).rejects.toThrow(/course_id/);
    await expect(add({ sub_account_id: SUB, people: [{ email: "a@b.co" }], course_id: COURSE, send_links: false })).rejects.toThrow(/Courses/);
    expect(called("addPeopleToPortal")).toHaveLength(0);
  });
});
