import { withService, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, pageEventToken, pagePopupNumbers, prunePopupVisits, recordPopupEvent, trackerCode } from "../src";

/** docs/FUNNELS.md "Pop-up numbers" */
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const v = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const content = {
  theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
  seo: { title: "", description: "" },
  sections: [],
  popup: { formId: "00000000-0000-4000-8000-0000000000ff", heading: null, subheading: null, trigger: "click", frequency: "visit" },
  popups: [{ id: "pp-exit0001", name: "Exit", formId: null, message: { heading: "Wait" }, trigger: "exit", frequency: "visit", size: "md", position: "center" }],
};

async function page(published: boolean) {
  const [row] = await t.admin.execute<{ id: string }>(sql`
    insert into pages (agency_id, sub_account_id, title, slug, content, published_content, published_at)
    values (${agencyId}, ${subAccountId}, 'Offer', ${`offer-${Math.random().toString(36).slice(2, 8)}`}, ${JSON.stringify(content)}::jsonb,
      ${published ? JSON.stringify(content) : null}::jsonb, ${published ? sql`now()` : null})
    returning id`);
  return row!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("pop-up numbers", () => {
  it("counts openings and conversions per pop-up, person and day, only for pop-ups the live page has", async () => {
    const pageId = await page(true);
    // Two people open the main pop-up (one twice) and one sends its form; one opens the exit message.
    await recordPopupEvent(run, pageId, "main", v(1), "open");
    await recordPopupEvent(run, pageId, "main", v(1), "open");
    await recordPopupEvent(run, pageId, "main", v(2), "open");
    await recordPopupEvent(run, pageId, "main", v(2), "convert");
    await recordPopupEvent(run, pageId, "pp-exit0001", v(3), "open");
    // Not on the page, not a pop-up id, not a visitor: ignored.
    await recordPopupEvent(run, pageId, "pp-gone0001", v(4), "open");
    await recordPopupEvent(run, pageId, "../x", v(4), "open");
    await recordPopupEvent(run, pageId, "main", "not-a-uuid", "open");

    const n = await as((tx) => pagePopupNumbers(tx, subAccountId, pageId, 30));
    expect(n).toEqual({
      main: { opens: 3, visitors: 2, conversions: 1 },
      "pp-exit0001": { opens: 1, visitors: 1, conversions: 0 },
    });
    // Someone outside the account sees nothing.
    expect(await as((tx) => pagePopupNumbers(tx, subAccountId, pageId, 30), stranger)).toEqual({});

    // A page that isn't live counts nothing.
    const draft = await page(false);
    await recordPopupEvent(run, draft, "main", v(1), "open");
    expect(await as((tx) => pagePopupNumbers(tx, subAccountId, draft, 30))).toEqual({});

    // Older than the range: left out; older than 100 days: pruned.
    await t.admin.execute(sql`update page_popup_visits set day = day - 120 where page_id = ${pageId} and popup_id = 'pp-exit0001'`);
    expect(Object.keys(await as((tx) => pagePopupNumbers(tx, subAccountId, pageId, 30)))).toEqual(["main"]);
    expect(await prunePopupVisits(run)).toBeGreaterThanOrEqual(1);
    const [{ left }] = (await t.admin.execute<{ left: number }>(sql`select count(*)::int as left from page_popup_visits where page_id = ${pageId}`)) as unknown as [{ left: number }];
    expect(left).toBe(2);
  });

  it("the page's tracker sends a pop-up's events with the signed token and the visitor id", () => {
    const token = pageEventToken(v(9));
    const beacons: { url: string; body: string }[] = [];
    class FakeBlob {
      constructor(public parts: string[]) {}
    }
    const w: Record<string, unknown> = {};
    const navigator = { sendBeacon: (url: string, b: FakeBlob) => (beacons.push({ url, body: b.parts.join("") }), true) };
    const document = { forms: [], readyState: "complete", addEventListener() {} };
    const code = trackerCode({ visitor_id: v(5) }, { pageToken: token });
    new Function("window", "document", "navigator", "location", "Blob", "fetch", code)(w, document, navigator, { href: "https://lc.example.com/p" }, FakeBlob, () => Promise.resolve());
    const tr = w.asrTracking as { popup: (id: string, e: string) => void };
    beacons.length = 0; // the page view
    tr.popup("pp-exit0001", "open");
    tr.popup("main", "convert");
    tr.popup("pp-exit0001", "clicked"); // not an event
    tr.popup("<script>", "open"); // not a pop-up id
    expect(beacons.map((b) => b.url)).toEqual(["/api/track/popup", "/api/track/popup"]);
    expect(JSON.parse(beacons[0]!.body)).toEqual({ t: token, v: v(5), p: "pp-exit0001", e: "open" });
    expect(JSON.parse(beacons[1]!.body)).toMatchObject({ p: "main", e: "convert" });
  });
});
