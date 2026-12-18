import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, listChallenges, saveChallenge, setChallengeTasks } from "../src";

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
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("challenges list", () => {
  // The team's list counted every challenge's tasks as 0: Drizzle wrote the outer id bare inside the subqueries.
  it("counts each challenge's own tasks", async () => {
    const a = await as((tx) => saveChallenge(tx, scope(), { title: "3-day sprint", startsOn: "2030-01-01", days: 3 }));
    const b = await as((tx) => saveChallenge(tx, scope(), { title: "Empty", startsOn: "2030-02-01", days: 1 }));
    await as((tx) => setChallengeTasks(tx, scope(), a, [1, 2, 3].map((day) => ({ day, title: `Day ${day}` }))));
    const rows = await as((tx) => listChallenges(tx, subAccountId));
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(a)).toMatchObject({ tasks: 3, participants: 0, completed: 0 });
    expect(byId.get(b)).toMatchObject({ tasks: 0 });
  });
});
