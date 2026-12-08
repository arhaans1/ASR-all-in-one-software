import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, createWebinar, getWebinar, updateWebinar, webinarSettings, zonedLocalToIso } from "../src";

let t: TestDb;
let owner: string;
let subAccountId: string;
let agencyId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("webinar settings for partial edits", () => {
  it("reads wall-clock times in the webinar's time zone", () => {
    expect(zonedLocalToIso("2026-12-10T19:00", "Asia/Kolkata")).toBe("2026-12-10T13:30:00.000Z");
    expect(zonedLocalToIso("2026-07-01T09:00", "America/New_York")).toBe("2026-07-01T13:00:00.000Z");
    expect(zonedLocalToIso("2026-12-10T19:00:00+05:30", "UTC")).toBe("2026-12-10T13:30:00.000Z");
  });

  it("saving the settings read back changes nothing, and one field can change alone", async () => {
    const id = await as((tx) => createWebinar(tx, { agencyId, subAccountId, userId: owner }, "Fertility masterclass"));
    const moments = [
      { id: "offer-1", type: "offer" as const, at: 1800, title: "Join the programme", buttonLabel: "Enrol", url: "https://example.com/pay" },
      { id: "chat-1", type: "chat" as const, at: 60, name: "Priya", text: "Hello from Pune" },
    ];
    await as(async (tx) => {
      const cur = webinarSettings((await getWebinar(tx, subAccountId, id))!);
      await updateWebinar(tx, subAccountId, id, { ...cur, interactions: moments, tags: ["masterclass"], passwordMode: "set", password: "secret1" });
    });
    const before = await as(async (tx) => (await getWebinar(tx, subAccountId, id))!);
    await as((tx) => updateWebinar(tx, subAccountId, id, webinarSettings(before)));
    const after = await as(async (tx) => (await getWebinar(tx, subAccountId, id))!);
    expect(webinarSettings(after)).toEqual(webinarSettings(before));
    expect(after.passwordHash).toBe(before.passwordHash);
    expect(webinarSettings(after).interactions?.map((m) => m.id)).toEqual(["chat-1", "offer-1"]);

    await as((tx) => updateWebinar(tx, subAccountId, id, { ...webinarSettings(after), title: "Fertility masterclass 2" }));
    const renamed = await as(async (tx) => (await getWebinar(tx, subAccountId, id))!);
    expect({ ...webinarSettings(renamed), title: "x" }).toEqual({ ...webinarSettings(after), title: "x" });
    expect(renamed.title).toBe("Fertility masterclass 2");
  });
});
