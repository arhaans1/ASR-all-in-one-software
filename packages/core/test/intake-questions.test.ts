import { agencyMembers, mediaAssets, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  accountIntakeForm,
  attachIntakeQuestionFile,
  cleanIntakeForm,
  createAgency,
  createSubAccount,
  fieldShown,
  getClientIntake,
  getIntakeOverview,
  intakeFileAccepts,
  intakeFileClass,
  intakeProgress,
  listIntakeQuestionFiles,
  registerIntakeQuestionFile,
  removeIntakeQuestionFile,
  resolveIntakeForm,
  saveIntakeForm,
  saveIntakeSection,
  startAgencyDelivery,
  withQuestionFiles,
  type IntakeSection,
} from "../src";

// The onboarding form's own file questions and conditions (docs/ONBOARDING-REVAMP.md "Onboarding form: file questions and conditions").

const FORM = [
  {
    title: "Your brand",
    fields: [
      { label: "Do you have brand guidelines?", kind: "select", options: ["Yes", "No"], required: true },
      { label: "Brand guidelines", kind: "file", accept: "documents" as const, maxFiles: 1, required: true, showIf: { field: "Do you have brand guidelines?", equals: ["Yes"] } },
      { label: "Where you post", kind: "multiselect", options: ["Instagram", "YouTube"] },
      { label: "Best reel", kind: "url", showIf: { field: "Where you post", equals: ["instagram"] } },
      { label: "Shop photos", kind: "file", accept: "images" as const, maxFiles: 2, required: true },
      { label: "I'm happy for you to use them", kind: "checkbox" },
      { label: "Why not?", kind: "textarea", showIf: { field: "I'm happy for you to use them", equals: [false] } },
    ],
  },
];

describe("file questions and conditions (pure)", () => {
  it("cleans file questions and conditions: by label or key, choices by label, tick boxes as true / false", () => {
    const [s] = cleanIntakeForm(FORM);
    const f = Object.fromEntries(s!.fields.map((x) => [x.label, x]));
    expect(f["Brand guidelines"]).toMatchObject({ kind: "file", accept: "documents", maxFiles: 1, counted: true, showIf: { field: "f_do_you_have_brand_guidelines", equals: ["yes"] } });
    expect(f["Shop photos"]).toMatchObject({ kind: "file", accept: "images", maxFiles: 2 });
    expect(f["Best reel"]!.showIf).toEqual({ field: "f_where_you_post", equals: ["instagram"] });
    expect(f["Why not?"]!.showIf).toEqual({ field: "f_i_m_happy_for_you_to_use_them", equals: ["false", ""] });
    // Defaults: any file, up to 5.
    expect(cleanIntakeForm([{ title: "X", fields: [{ label: "Files", kind: "file" }] }])[0]!.fields[0]).toMatchObject({ accept: "any", maxFiles: 5 });
    // Kept when saved again (by key now).
    expect(cleanIntakeForm(cleanIntakeForm(FORM))).toEqual(cleanIntakeForm(FORM));
  });

  it("refuses a condition on a question below, a text question, or an answer the question doesn't have", () => {
    const one = (fields: unknown[]) => () => cleanIntakeForm([{ title: "X", fields }]);
    expect(one([{ label: "A", kind: "text", showIf: { field: "B", equals: ["x"] } }, { label: "B", kind: "select", options: ["x"] }])).toThrow('"A" can only depend on a choice or tick-box question above it in the same section.');
    expect(one([{ label: "B", kind: "text" }, { label: "A", kind: "text", showIf: { field: "B", equals: ["x"] } }])).toThrow("can only depend on a choice or tick-box question");
    expect(one([{ label: "B", kind: "select", options: ["x"] }, { label: "A", kind: "text", showIf: { field: "B", equals: ["y"] } }])).toThrow('"A": "y" isn\'t one of the choices of "B".');
    expect(one([{ label: "B", kind: "select", options: ["x"] }, { label: "A", kind: "text", showIf: { field: "B", equals: [] } }])).toThrow('"A": choose which answers of "B" show it.');
    expect(one([{ label: "B", kind: "checkbox" }, { label: "A", kind: "text", showIf: { field: "B", equals: ["maybe"] } }])).toThrow("isn't an answer of a tick box");
    expect(one([{ label: "A", kind: "file", maxFiles: 21 }])).toThrow("Up to 20 files");
    // A built-in choice above works too (its choices come from the code).
    const [offer] = cleanIntakeForm([{ key: "offer", title: "Offer", fields: [{ key: "hasPaidProgramme", label: "Paid?", kind: "select" }, { label: "Price list", kind: "file", showIf: { field: "hasPaidProgramme", equals: ["Yes"] } }] }]);
    expect(offer!.fields.find((x) => x.label === "Price list")!.showIf).toEqual({ field: "hasPaidProgramme", equals: ["yes"] });
  });

  it("shows questions by their conditions (several choices, chains), and counts file questions by their files", () => {
    const [section] = resolveIntakeForm(cleanIntakeForm(FORM)) as IntakeSection[];
    const field = (label: string) => section!.fields.find((f) => f.label === label)!;
    const shown = (label: string, a: Record<string, unknown>) => fieldShown(section!, field(label), { [section!.key]: a });
    expect(shown("Brand guidelines", {})).toBe(false);
    expect(shown("Brand guidelines", { f_do_you_have_brand_guidelines: "yes" })).toBe(true);
    expect(shown("Best reel", { f_where_you_post: ["youtube", "instagram"] })).toBe(true);
    expect(shown("Best reel", { f_where_you_post: ["youtube"] })).toBe(false);
    expect(shown("Why not?", {})).toBe(true);
    expect(shown("Why not?", { f_i_m_happy_for_you_to_use_them: true })).toBe(false);

    const form = [section!];
    const a = { [section!.key]: { f_do_you_have_brand_guidelines: "no" } };
    // Counted: the choice (done), the shop photos (no files yet); the guidelines are hidden.
    expect(intakeProgress(a, [], form).sections[0]).toMatchObject({ answered: 1, total: 2 });
    const files = [{ id: "1", section: section!.key, field: "f_shop_photos", name: "a.png" }];
    expect(intakeProgress(withQuestionFiles(a, files), [], form).sections[0]).toMatchObject({ answered: 2, total: 2, complete: true });
    expect(a[section!.key]).toEqual({ f_do_you_have_brand_guidelines: "no" });
    expect(intakeFileClass("application/pdf")).toBe("document");
    expect(intakeFileAccepts("media", "video")).toBe(true);
    expect(intakeFileAccepts("images", "video")).toBe(false);
  });
});

let t: TestDb;
let owner: string;
let client: string;
let agencyId: string;
let sub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
/** The database's refusal (its message is on the query error's cause). */
const refused = async (p: Promise<unknown>, re: RegExp) => {
  const e = (await p.then(() => null, (x: unknown) => x)) as { message?: string; cause?: { message?: string } } | null;
  expect(e, "expected a refusal").not.toBeNull();
  expect(e!.cause?.message ?? e!.message).toMatch(re);
};

describe("file questions and conditions (database)", () => {
  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    client = await t.createUser("client@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "Files Co", slug: "files-co" }));
    sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Shop" }));
    await t.admin.insert(subAccountMembers).values({ subAccountId: sub, agencyId, userId: client, role: "user", modules: ["onboarding"] });
    void agencyMembers;
    await as(owner, (tx) => startAgencyDelivery(tx, agencyId, null));
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("saves the form, and the database refuses a bad file question or condition", async () => {
    const saved = await as(owner, (tx) => saveIntakeForm(tx, agencyId, FORM));
    expect(saved.sections[0]!.fields.find((f) => f.label === "Shop photos")).toMatchObject({ kind: "file", accept: "images", maxFiles: 2 });
    const bad = (fields: unknown[]) => t.admin.execute(sql`update public.agency_delivery set intake_form = ${JSON.stringify([{ key: "sec_x", title: "X", fields }])}::jsonb where agency_id = ${agencyId}::uuid`);
    await refused(bad([{ key: "f_a", label: "A", kind: "file", counted: false }]), /a file question takes/);
    await refused(bad([{ key: "f_a", label: "A", kind: "text", counted: false, accept: "any", maxFiles: 2 }]), /a file question takes/);
    await refused(bad([{ key: "f_a", label: "A", kind: "file", counted: false, accept: "all", maxFiles: 2 }]), /a file question takes/);
    await refused(bad([{ key: "f_a", label: "A", kind: "text", counted: false, showIf: { field: "f_b", equals: ["x"] } }, { key: "f_b", label: "B", kind: "checkbox", counted: false }]), /question above it/);
    await refused(bad([{ key: "f_b", label: "B", kind: "checkbox", counted: false }, { key: "f_a", label: "A", kind: "text", counted: false, showIf: { field: "f_b", equals: [] } }]), /question above it/);
  });

  it("the client adds files to a question; the completion, the limits and the team's view follow", async () => {
    const scope = { agencyId, subAccountId: sub, userId: client };
    const sec = (await as(client, (tx) => accountIntakeForm(tx, sub))).sections[0]!.key;
    await as(client, (tx) => saveIntakeSection(tx, scope, sec, { f_do_you_have_brand_guidelines: "no" }));
    expect((await as(client, (tx) => getClientIntake(tx, sub))).completion).toBe(50);

    const photo = (n = 1) => ({ section: sec, field: "f_shop_photos", path: `${sub}/other/${crypto.randomUUID()}.png`, name: `shop-${n}.png`, mime: "image/png", sizeBytes: 1000, width: 10, height: 10 });
    const first = await as(client, (tx) => registerIntakeQuestionFile(tx, scope, photo(1)));
    expect(first.completion).toBe(100);
    expect(first.file).toMatchObject({ section: sec, field: "f_shop_photos", name: "shop-1.png" });
    await as(client, (tx) => registerIntakeQuestionFile(tx, scope, photo(2)));
    await expect(as(client, (tx) => registerIntakeQuestionFile(tx, scope, photo(3)))).rejects.toThrow('"Shop photos" takes up to 2 files. Remove one first.');
    await expect(as(client, (tx) => registerIntakeQuestionFile(tx, scope, { ...photo(), mime: "application/pdf", path: `${sub}/docs/${crypto.randomUUID()}.pdf` }))).rejects.toThrow('"Shop photos" takes images.');
    await expect(as(client, (tx) => registerIntakeQuestionFile(tx, scope, { ...photo(), field: "f_where_you_post" }))).rejects.toThrow("That question doesn't take files.");
    await expect(as(client, (tx) => registerIntakeQuestionFile(tx, scope, { ...photo(), field: "f_brand_guidelines", mime: "application/pdf", path: `${sub}/other/${crypto.randomUUID()}.pdf` }))).rejects.toThrow("That file isn't in this account's library.");

    // The team sees the files' names with the answers, and the files themselves.
    const overview = await as(owner, (tx) => getIntakeOverview(tx, sub));
    expect(overview.sections[0]!.items.find((i) => i.key === "f_shop_photos")).toEqual({ key: "f_shop_photos", label: "Shop photos", value: "shop-1.png, shop-2.png" });
    expect(overview.questionFiles.map((f) => f.name)).toEqual(["shop-1.png", "shop-2.png"]);
    expect(overview.questionFiles[0]!.url).toMatch(/\/other\//);

    // Taking both out: the question isn't answered any more.
    for (const f of await as(client, (tx) => listIntakeQuestionFiles(tx, sub))) await as(client, (tx) => removeIntakeQuestionFile(tx, scope, f.id));
    expect((await as(client, (tx) => getClientIntake(tx, sub))).completion).toBe(50);

    // A document already in the Library goes onto the guidelines question (MCP: upload it first, then attach it).
    await as(client, (tx) => saveIntakeSection(tx, scope, sec, { f_do_you_have_brand_guidelines: "yes" }));
    const [doc] = await t.admin
      .insert(mediaAssets)
      .values({ agencyId, subAccountId: sub, folder: "other", name: "Guidelines.pdf", bucket: "library", path: `${sub}/docs/${crypto.randomUUID()}.pdf`, mime: "application/pdf", sizeBytes: 2000, createdBy: client })
      .returning({ id: mediaAssets.id });
    const attached = await as(client, (tx) => attachIntakeQuestionFile(tx, scope, { fileId: doc!.id, section: sec, field: "f_brand_guidelines" }));
    expect(attached.file).toMatchObject({ name: "Guidelines.pdf", url: null, field: "f_brand_guidelines" });
    await expect(as(client, (tx) => attachIntakeQuestionFile(tx, scope, { fileId: doc!.id, section: sec, field: "f_brand_guidelines" }))).rejects.toThrow("already on a question");
    // Counted: the choice, the guidelines (1 file), the shop photos (none).
    expect((await as(client, (tx) => getClientIntake(tx, sub))).completion).toBe(67);
  });
});
