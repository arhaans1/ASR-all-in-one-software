import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { buildLaterRecords, createAgency, createBuildCheckpoint, createBuildSession, createCalendar, createForm, createHtmlPage, createSubAccount, removeBuildLaterRecords } from "../src";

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

// docs/AI-BUILDER.md "Restoring": after going back to a version, the records made later are listed with what uses them,
// and only the ones the person picks are deleted; one in use only once they confirmed it by name.
describe("records a build made after a version", () => {
  it("lists them with their submissions and bookings, and deletes only what the person picked and confirmed", async () => {
    const session = await as((tx) => createBuildSession(tx, scope(), { mode: "html", title: "Masterclass" }));
    const page = await as((tx) => createHtmlPage(tx, scope(), { title: "Opt-in", html: "<h1>Hi</h1>" }));
    await as((tx) =>
      createBuildCheckpoint(tx, scope(), session.id, { turn: 1, summary: "", touchedPageIds: [page.id], before: new Map([[page.id, null]]), assets: [{ kind: "page", id: page.id, name: "Opt-in" }] }),
    );
    const used = await as((tx) => createForm(tx, scope(), "Registration"));
    const spare = await as((tx) => createForm(tx, scope(), "Spare form"));
    const calendar = await as((tx) => createCalendar(tx, scope(), "Discovery call"));
    await as((tx) =>
      createBuildCheckpoint(tx, scope(), session.id, {
        turn: 2,
        summary: "",
        touchedPageIds: [],
        before: new Map(),
        assets: [
          { kind: "form", id: used, name: "Registration" },
          { kind: "form", id: spare, name: "Spare form" },
          { kind: "calendar", id: calendar, name: "Discovery call" },
        ],
      }),
    );
    await t.admin.execute(
      sql`insert into form_submissions (agency_id, sub_account_id, form_id, answers) values (${agencyId}, ${subAccountId}, ${used}, '[]'), (${agencyId}, ${subAccountId}, ${used}, '[]')`,
    );

    // After v1: the two forms and the calendar (the page was made in v1, so it stays out).
    const later = await as((tx) => buildLaterRecords(tx, subAccountId, session.id, 1));
    expect(later.map((r) => [r.kind, r.name, r.uses])).toEqual([
      ["form", "Registration", "2 submissions"],
      ["form", "Spare form", null],
      ["calendar", "Discovery call", null],
    ]);
    // Before the build (v0) the page is listed too.
    expect((await as((tx) => buildLaterRecords(tx, subAccountId, session.id, 0))).map((r) => r.kind)).toEqual(["page", "form", "form", "calendar"]);

    // A form with submissions isn't deleted without the person's confirmation; one not made after v1 is ignored.
    const first = await as((tx) =>
      removeBuildLaterRecords(tx, subAccountId, session.id, 1, [
        { kind: "form", id: used },
        { kind: "form", id: spare },
        { kind: "page", id: page.id },
      ]),
    );
    expect(first.removed.map((r) => r.name)).toEqual(["Spare form"]);
    expect(first.kept).toEqual([expect.objectContaining({ name: "Registration", reason: "It has 2 submissions: confirm to delete it." })]);
    expect((await as((tx) => buildLaterRecords(tx, subAccountId, session.id, 1))).map((r) => r.name)).toEqual(["Registration", "Discovery call"]);

    // Confirmed: it goes.
    const second = await as((tx) => removeBuildLaterRecords(tx, subAccountId, session.id, 1, [{ kind: "form", id: used }], { confirmInUse: true }));
    expect(second.removed.map((r) => r.name)).toEqual(["Registration"]);
    expect((await as((tx) => buildLaterRecords(tx, subAccountId, session.id, 1))).map((r) => r.name)).toEqual(["Discovery call"]);
  });
});
