import { agencyMembers, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  accountFunnelTypeName,
  addBuiltinFunnelType,
  archiveAgencyFunnelType,
  BUILTIN_FUNNEL_TYPES,
  changeFunnelType,
  createAgency,
  createAgencyFunnelType,
  createSubAccount,
  getAgencyFunnelType,
  getClientWorkspace,
  getProject,
  launchProject,
  listAgencyFunnelTypes,
  missingBuiltinFunnelTypes,
  ONBOARDING_PHASE,
  reorderAgencyFunnelTypes,
  setFunnelType,
  updateAgencyFunnelType,
} from "../src";

// Funnel types and task templates per agency (docs/ONBOARDING-REVAMP.md §9).
let t: TestDb;
let owner: string;
let staff: string;
let client: string;
let agencyId: string;
let sub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  client = await t.createUser("client@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Funnels Co", slug: "funnels-co" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: staff, role: "staff" });
  await t.admin.execute(sql`update memberships set role_id = (select id from roles where key = 'agency_staff' and agency_id is null) where user_id = ${staff} and agency_id = ${agencyId}`);
  sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: sub, agencyId, userId: client, role: "user", modules: ["onboarding"] });
});

afterAll(async () => {
  await t?.cleanup();
});

const phases = [
  { name: "Workshop prep", dueAfter: "onboarding" as const, dueDays: 3, tasks: [{ name: "Workshop slides", owner: "team" as const }, { name: "Approve the slides", owner: "client" as const, isApproval: true }] },
  { name: "Launch", tasks: [{ name: "Run ads", owner: "team" as const }] },
];

describe("funnel types per agency", () => {
  it("uses the built-in list until the agency changes something", async () => {
    const list = await as(owner, (tx) => listAgencyFunnelTypes(tx, agencyId));
    expect(list.customised).toBe(false);
    expect(list.types.map((x) => x.key)).toEqual(["free_webinar", "paid_webinar", "vsl_call", "paid_vsl_call", "long_form_call", "paid_long_form_call", "cam", "lead_magnet", "lead_gen", "blank"]);
    expect(list.types.filter((x) => ["lead_gen", "blank"].includes(x.key)).map((x) => [x.name, x.builderType])).toEqual([
      ["Lead generation", "lead_gen"],
      ["Start from scratch", "blank"],
    ]);
    // The templates leave out the shared onboarding phase; built-ins that the funnel builder has map to it.
    expect(BUILTIN_FUNNEL_TYPES.every((x) => x.template.every((p) => !p.tasks.some((k) => "isOnboarding" in k)))).toBe(true);
    expect(list.types.find((x) => x.key === "cam")!.builderType).toBe("cam");
    expect(list.types.find((x) => x.key === "paid_vsl_call")!.builderType).toBe("paid_vsl_call");
  });

  it("only owners and admins change them; adding one copies the built-in list first and gets an agency_ key", async () => {
    await expect(as(staff, (tx) => createAgencyFunnelType(tx, agencyId, { name: "Workshop" }))).rejects.toThrow("Only agency owners and admins can change funnel types.");
    await expect(as(client, (tx) => createAgencyFunnelType(tx, agencyId, { name: "Workshop" }))).rejects.toThrow();
    const workshop = await as(owner, (tx) => createAgencyFunnelType(tx, agencyId, { name: "Workshop" }));
    expect(workshop).toMatchObject({ key: "agency_workshop", name: "Workshop", projectName: "Workshop Funnel", template: [], archived: false });
    const copy = await as(owner, (tx) => createAgencyFunnelType(tx, agencyId, { name: "Workshop", projectName: "Big Workshop", copyFrom: "cam" }));
    expect(copy.key).toBe("agency_workshop_2");
    expect(copy.template).toEqual(BUILTIN_FUNNEL_TYPES.find((x) => x.key === "cam")!.template);
    expect(copy.builderType).toBe("cam");
    const list = await as(owner, (tx) => listAgencyFunnelTypes(tx, agencyId));
    expect(list.customised).toBe(true);
    expect(list.types.map((x) => x.key)).toEqual([...BUILTIN_FUNNEL_TYPES.map((x) => x.key), "agency_workshop", "agency_workshop_2"]);
    // Staff read them; renaming by staff is refused.
    expect((await as(staff, (tx) => listAgencyFunnelTypes(tx, agencyId))).types).toHaveLength(BUILTIN_FUNNEL_TYPES.length + 2);
    await expect(as(staff, (tx) => updateAgencyFunnelType(tx, agencyId, "agency_workshop", { name: "X" }))).rejects.toThrow("Only agency owners and admins");
    await expect(as(owner, (tx) => updateAgencyFunnelType(tx, agencyId, "agency_nope", { name: "X" }))).rejects.toThrow("Funnel type not found.");
  });

  it("saves a template, renames, and checks it", async () => {
    const saved = await as(owner, (tx) => updateAgencyFunnelType(tx, agencyId, "agency_workshop", { name: "Workshop funnel", projectName: "Workshop Launch", builderType: "free_webinar", template: phases }));
    expect(saved).toMatchObject({ key: "agency_workshop", name: "Workshop funnel", projectName: "Workshop Launch", builderType: "free_webinar" });
    expect(saved.template).toEqual(phases);
    await expect(as(owner, (tx) => updateAgencyFunnelType(tx, agencyId, "agency_workshop", { template: [{ name: "", tasks: [] }] }))).rejects.toThrow("Name every phase");
    await expect(as(owner, (tx) => updateAgencyFunnelType(tx, agencyId, "agency_workshop", { builderType: "nope" as never }))).rejects.toThrow();
  });

  it("launches a project from the agency's type: Client Onboarding first, then its phases; the client sees its name", async () => {
    const scope = { agencyId, subAccountId: sub, userId: owner };
    const id = await as(owner, (tx) => launchProject(tx, scope, { funnelType: "agency_workshop", operatorId: owner }));
    const p = (await as(owner, (tx) => getProject(tx, sub, id)))!;
    expect(p).toMatchObject({ name: "Workshop Launch", funnelType: "agency_workshop" });
    expect(p.phases.map((x) => x.name)).toEqual([ONBOARDING_PHASE.name, "Workshop prep", "Launch"]);
    expect(p.phases[1]).toMatchObject({ dueAfter: "onboarding", dueDays: 3 });
    expect(p.phases[1]!.tasks.map((x) => [x.name, x.owner, x.isApproval])).toEqual([
      ["Workshop slides", "team", false],
      ["Approve the slides", "client", true],
    ]);
    expect(await as(client, (tx) => accountFunnelTypeName(tx, sub, "agency_workshop"))).toBe("Workshop funnel");
    expect((await as(client, (tx) => getClientWorkspace(tx, sub))).funnelTypeName).toBe("Workshop funnel");

    // Changing to another type rebuilds the board, keeping Client Onboarding.
    await as(owner, (tx) => changeFunnelType(tx, scope, "agency_workshop_2", id));
    const q = (await as(owner, (tx) => getProject(tx, sub, id)))!;
    expect(q).toMatchObject({ name: "Big Workshop", funnelType: "agency_workshop_2" });
    expect(q.phases[0]!.name).toBe(ONBOARDING_PHASE.name);
    expect(q.phases.slice(1).map((x) => x.name)).toEqual(BUILTIN_FUNNEL_TYPES.find((x) => x.key === "cam")!.template.map((x) => x.name));
  });

  it("archives (at least one stays), restores and reorders; archived types can't be picked anew", async () => {
    await as(owner, (tx) => archiveAgencyFunnelType(tx, agencyId, "agency_workshop"));
    expect((await as(owner, (tx) => listAgencyFunnelTypes(tx, agencyId))).types.some((x) => x.key === "agency_workshop")).toBe(false);
    expect((await as(owner, (tx) => getAgencyFunnelType(tx, agencyId, "agency_workshop", { includeArchived: true })))!.archived).toBe(true);
    const other = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other" }));
    await expect(as(owner, (tx) => setFunnelType(tx, other, "agency_workshop"))).rejects.toThrow("Pick one of the agency's funnel types.");
    await expect(as(owner, (tx) => launchProject(tx, { agencyId, subAccountId: other, userId: owner }, { funnelType: "agency_workshop" }))).rejects.toThrow("Pick one of the agency's funnel types.");
    await as(owner, (tx) => archiveAgencyFunnelType(tx, agencyId, "agency_workshop", false));
    await as(owner, (tx) => setFunnelType(tx, other, "agency_workshop"));

    await as(owner, (tx) => reorderAgencyFunnelTypes(tx, agencyId, ["agency_workshop", "cam"]));
    expect((await as(owner, (tx) => listAgencyFunnelTypes(tx, agencyId))).types.slice(0, 3).map((x) => x.key)).toEqual(["agency_workshop", "cam", "free_webinar"]);
    await expect(as(owner, (tx) => reorderAgencyFunnelTypes(tx, agencyId, ["nope"]))).rejects.toThrow("Funnel type nope not found.");
    await expect(as(staff, (tx) => reorderAgencyFunnelTypes(tx, agencyId, ["cam"]))).rejects.toThrow("Only agency owners and admins");

    // Archive all but one; the last can't go.
    const keys = (await as(owner, (tx) => listAgencyFunnelTypes(tx, agencyId))).types.map((x) => x.key);
    for (const k of keys.slice(1)) await as(owner, (tx) => archiveAgencyFunnelType(tx, agencyId, k));
    await expect(as(owner, (tx) => archiveAgencyFunnelType(tx, agencyId, keys[0]!))).rejects.toThrow("Keep at least one funnel type.");
    const rows = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from agency_funnel_types where agency_id = ${agencyId} and archived_at is null`);
    expect(rows[0]!.n).toBe(1);
  });

  it("adds built-in types an agency's own copy doesn't have (added to the built-in list later), or brings an archived one back", async () => {
    const other = await as(owner, (tx) => createAgency(tx, { name: "Older Co", slug: "older-co" }));
    // Its copy predates Lead generation and Start from scratch.
    await as(owner, (tx) => createAgencyFunnelType(tx, other, { name: "Workshop" }));
    await t.admin.execute(sql`delete from agency_funnel_types where agency_id = ${other} and key in ('lead_gen', 'blank')`);
    const before = await as(owner, (tx) => listAgencyFunnelTypes(tx, other, { includeArchived: true }));
    expect(missingBuiltinFunnelTypes(before.types).map((x) => x.key)).toEqual(["lead_gen", "blank"]);

    await expect(as(staff, (tx) => addBuiltinFunnelType(tx, other, "lead_gen"))).rejects.toThrow();
    await expect(as(owner, (tx) => addBuiltinFunnelType(tx, other, "agency_workshop"))).rejects.toThrow("That isn't one of the built-in funnel types.");
    const added = await as(owner, (tx) => addBuiltinFunnelType(tx, other, "lead_gen"));
    expect(added).toMatchObject({ key: "lead_gen", name: "Lead generation", projectName: "Lead Generation Funnel", builderType: "lead_gen", archived: false });
    expect(added.template).toEqual(BUILTIN_FUNNEL_TYPES.find((x) => x.key === "lead_gen")!.template);
    const after = await as(owner, (tx) => listAgencyFunnelTypes(tx, other));
    expect(after.types.at(-1)!.key).toBe("lead_gen");
    expect(missingBuiltinFunnelTypes(after.types).map((x) => x.key)).toEqual(["blank"]);

    // Adding it again changes nothing; an archived copy comes back.
    await as(owner, (tx) => addBuiltinFunnelType(tx, other, "lead_gen"));
    await as(owner, (tx) => archiveAgencyFunnelType(tx, other, "lead_gen"));
    expect((await as(owner, (tx) => addBuiltinFunnelType(tx, other, "lead_gen"))).archived).toBe(false);
    const rows = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from agency_funnel_types where agency_id = ${other} and key = 'lead_gen'`);
    expect(rows[0]!.n).toBe(1);

    // Accounts can pick and launch it.
    const acct = await as(owner, (tx) => createSubAccount(tx, { agencyId: other, name: "Leads" }));
    await as(owner, (tx) => setFunnelType(tx, acct, "lead_gen"));
    await as(owner, (tx) => addBuiltinFunnelType(tx, other, "blank"));
    await as(owner, (tx) => setFunnelType(tx, acct, "blank"));
  });
});
