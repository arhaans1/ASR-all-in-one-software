import { metaAdAccounts, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMetaAdAccount,
  clearMetaCache,
  combineAdsReports,
  configFromAccount,
  createAgency,
  createSubAccount,
  getMetaLink,
  linkVisibleMetaAdAccount,
  listAdAccounts,
  listAgencyMetaAdAccounts,
  listMetaAdAccounts,
  metaAccountClient,
  metaClientForAdAccount,
  metaClientState,
  MetaClient,
  pickableMetaAdAccounts,
  pickMetaAdAccount,
  removeClientMetaToken,
  removeMetaAdAccount,
  requireMetaAdAccount,
  saveClientMetaToken,
  saveMetaConnection,
  saveMetaLink,
  updateMetaAdAccountSettings,
  type AdMetrics,
  type AdsReport,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const AGENCY_TOKEN = "EAAB" + "x".repeat(60);
const CLIENT_TOKEN = "EAAC" + "y".repeat(60);
const A1 = "act_1111111";
const A2 = "act_2222222";
const A3 = "act_3333333";

/** Meta's ad account list, by token: the agency's system user sees A1 and A2, the client's own token A2 and A3. */
function graph(seen: string[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    seen.push(auth);
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v[\d.]+\//, "");
    const row = (id: string, name: string, currency = "INR") => ({ id, name, currency, account_status: 1 });
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (path === "me/adaccounts") {
      return json({ data: auth.endsWith(AGENCY_TOKEN) ? [row(A1, "Clinic Ads"), row(A2, "Shared Ads")] : [row(A2, "Shared Ads"), row(A3, "Course Ads", "USD")] });
    }
    return json({ data: [] });
  }) as typeof fetch;
}

let t: TestDb;
let owner: string;
let clientAdmin: string;
let member: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  clientAdmin = await t.createUser("client-admin@example.com");
  member = await t.createUser("member@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Dr Mehta" }));
  // Client admins connect Meta and link ad accounts only on self-managed accounts (docs/META_ADS.md "Managed accounts").
  await t.admin.execute(sql`update sub_accounts set management = 'self' where id = ${subAccountId}::uuid`);
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: clientAdmin, role: "admin" },
    { subAccountId, agencyId, userId: member, role: "user", modules: ["meta_ads"] },
    { subAccountId, agencyId, userId: outsider, role: "user", modules: ["contacts"] },
  ]);
  await as(owner, (tx) => saveMetaConnection(tx, { agencyId, userId: owner }, { token: AGENCY_TOKEN, appSecret: "" }, graph()));
});

beforeEach(() => clearMetaCache());

afterAll(async () => {
  await t?.cleanup();
});

describe("several ad accounts per client account", () => {
  it("links any number of ad accounts, keeps their order, and adding one again doesn't duplicate it", async () => {
    // The old single link (saveMetaLink) adds an account with its result settings.
    await as(owner, (tx) => saveMetaLink(tx, scope(), { adAccountId: A1, accountName: "Clinic Ads", resultType: "purchase", resultEvents: ["standard"], campaignFilter: "" }));
    const second = await as(owner, (tx) => addMetaAdAccount(tx, scope(), { adAccountId: "2222222", accountName: "Shared Ads", currency: "inr", source: "agency" }));
    expect(await as(owner, (tx) => addMetaAdAccount(tx, scope(), { adAccountId: A2, accountName: "Shared Ads (renamed)", currency: "INR", source: "agency" }))).toBe(second);
    const list = await as(member, (tx) => listMetaAdAccounts(tx, subAccountId));
    expect(list.map((a) => [a.adAccountId, a.accountName, a.currency, a.source, a.position])).toEqual([
      [A1, "Clinic Ads", null, "agency", 0],
      [A2, "Shared Ads (renamed)", "INR", "agency", 1],
    ]);
    expect(configFromAccount(list[0]!)).toEqual({ accountId: A1, mode: "purchase", standard: true, customConversions: [], campaignFilter: null });
    // The first one is still the "link" older code reads.
    expect(await as(member, (tx) => getMetaLink(tx, subAccountId))).toMatchObject({ adAccountId: A1, resultType: "purchase" });
    expect((await as(owner, (tx) => listAgencyMetaAdAccounts(tx, agencyId))).map((a) => a.adAccountId)).toEqual([A1, A2]);
  });

  it("only admins link, change or unlink; only Meta Ads members see them", async () => {
    await expect(as(member, (tx) => addMetaAdAccount(tx, { ...scope(), userId: member }, { adAccountId: A3, source: "agency" }))).rejects.toThrow("Only admins");
    const [first] = await as(member, (tx) => listMetaAdAccounts(tx, subAccountId));
    await expect(as(member, (tx) => updateMetaAdAccountSettings(tx, subAccountId, first!.id, { resultType: "auto", resultEvents: [], campaignFilter: "" }))).rejects.toThrow();
    await expect(as(member, (tx) => removeMetaAdAccount(tx, subAccountId, first!.id))).rejects.toThrow();
    expect(await as(outsider, (tx) => listMetaAdAccounts(tx, subAccountId))).toEqual([]);
    await as(clientAdmin, (tx) => updateMetaAdAccountSettings(tx, subAccountId, first!.id, { resultType: "schedule", resultEvents: ["standard"], campaignFilter: "Mehta" }));
    expect((await as(member, (tx) => listMetaAdAccounts(tx, subAccountId)))[0]).toMatchObject({ resultType: "schedule", campaignFilter: "Mehta" });
  });

  it("picks an account by its act id, digits or row id, and names the linked ones when it isn't linked", async () => {
    const list = await as(member, (tx) => listMetaAdAccounts(tx, subAccountId));
    expect(pickMetaAdAccount(list)?.adAccountId).toBe(A1);
    expect(pickMetaAdAccount(list, "2222222")?.adAccountId).toBe(A2);
    expect(pickMetaAdAccount(list, list[1]!.id)?.adAccountId).toBe(A2);
    expect(pickMetaAdAccount(list, A3)).toBeNull();
    expect(() => requireMetaAdAccount(list, A3)).toThrow(`Linked: Clinic Ads (${A1}), Shared Ads (renamed) (${A2})`);
    expect(() => requireMetaAdAccount([], null)).toThrow("No Meta ad account is linked");
  });

  it("reads each account with the connection it was linked with, and only links accounts that connection can see", async () => {
    await as(clientAdmin, (tx) => saveClientMetaToken(tx, { agencyId, subAccountId, userId: clientAdmin }, CLIENT_TOKEN, graph()));
    // Agency-linked accounts stay (the client's token can't see A1, but it was linked with the agency's).
    expect((await as(member, (tx) => listMetaAdAccounts(tx, subAccountId))).map((a) => a.adAccountId)).toEqual([A1, A2]);
    const seen: string[] = [];
    const agency = (await as(member, (tx) => metaAccountClient(tx, subAccountId, "agency", graph(seen))))!;
    const own = (await as(member, (tx) => metaAccountClient(tx, subAccountId, "client", graph(seen))))!;
    await listAdAccounts(agency, true);
    await listAdAccounts(own, true);
    expect(seen).toEqual([`Bearer ${AGENCY_TOKEN}`, `Bearer ${CLIENT_TOKEN}`]);
    await expect(as(outsider, (tx) => metaAccountClient(tx, subAccountId, "agency", graph()))).rejects.toThrow();

    // Agency members pick from both connections; an account both can see is offered with the client's own.
    const pickable = await pickableMetaAdAccounts({ client: own, agency }, true);
    expect(pickable.map((a) => [a.id, a.source])).toEqual([
      [A3, "client"],
      [A2, "client"],
      [A1, "agency"],
    ]);

    await expect(as(clientAdmin, (tx) => linkVisibleMetaAdAccount(tx, { agencyId, subAccountId, userId: clientAdmin }, { adAccountId: A1, source: "client" }, own))).rejects.toThrow("can't see this ad account");
    const a3 = await as(clientAdmin, (tx) => linkVisibleMetaAdAccount(tx, { agencyId, subAccountId, userId: clientAdmin }, { adAccountId: "3333333", source: "client" }, own));
    expect((await as(member, (tx) => listMetaAdAccounts(tx, subAccountId))).find((a) => a.id === a3)).toMatchObject({ adAccountId: A3, accountName: "Course Ads", currency: "USD", source: "client" });

    // A launch in A3 uses the client's token; one in A1 the agency's.
    seen.length = 0;
    await listAdAccounts((await as(member, (tx) => metaClientForAdAccount(tx, subAccountId, A3, graph(seen))))!, true);
    await listAdAccounts((await as(member, (tx) => metaClientForAdAccount(tx, subAccountId, A1, graph(seen))))!, true);
    expect(seen).toEqual([`Bearer ${CLIENT_TOKEN}`, `Bearer ${AGENCY_TOKEN}`]);
  });

  it("states the connection problems of every linked account", async () => {
    const link = await as(member, (tx) => getMetaLink(tx, subAccountId));
    const accounts = await as(member, (tx) => listMetaAdAccounts(tx, subAccountId));
    expect(metaClientState(link, true, new Date(), accounts)).toEqual({ state: "linked", note: "3 ad accounts · Client's and agency's Meta connections" });
    expect(metaClientState(link, false, new Date(), accounts)).toMatchObject({ state: "token_issue", note: "3 ad accounts · The agency's Meta token isn't connected" });
    expect(metaClientState(link, true, new Date(), [])).toMatchObject({ state: "not_linked" });
    expect(metaClientState({ ...link!, tokenExpiresAt: new Date("2026-01-01") }, true, new Date("2026-02-01"), accounts.filter((a) => a.source === "client"))).toMatchObject({ state: "token_issue" });
  });

  it("unlinks the client's accounts its new token can't see, and all of them when the connection is removed", async () => {
    // A token that only sees A2: A3 (linked with the client's own connection) goes, A1 and A2 (agency) stay.
    const onlyA2 = (async () => new Response(JSON.stringify({ data: [{ id: A2, name: "Shared Ads", currency: "INR", account_status: 1 }] }), { status: 200 })) as unknown as typeof fetch;
    await as(clientAdmin, (tx) => saveClientMetaToken(tx, { agencyId, subAccountId, userId: clientAdmin }, CLIENT_TOKEN, onlyA2));
    expect((await as(member, (tx) => listMetaAdAccounts(tx, subAccountId))).map((a) => [a.adAccountId, a.source])).toEqual([
      [A1, "agency"],
      [A2, "agency"],
    ]);
    const a3 = await as(clientAdmin, (tx) => addMetaAdAccount(tx, { agencyId, subAccountId, userId: clientAdmin }, { adAccountId: A3, source: "client" }));
    await as(clientAdmin, (tx) => removeClientMetaToken(tx, subAccountId));
    expect((await as(member, (tx) => listMetaAdAccounts(tx, subAccountId))).some((a) => a.id === a3)).toBe(false);
    expect(await as(member, (tx) => metaAccountClient(tx, subAccountId, "client", graph()))).toBeNull();
    // Unlink one.
    const [first] = await as(member, (tx) => listMetaAdAccounts(tx, subAccountId));
    await as(owner, (tx) => removeMetaAdAccount(tx, subAccountId, first!.id));
    expect((await t.admin.select().from(metaAdAccounts).where(eq(metaAdAccounts.subAccountId, subAccountId))).map((a) => a.adAccountId)).toEqual([A2]);
  });

  it("keeps clients out of other agencies' accounts", async () => {
    const other = await as(outsider, (tx) => createAgency(tx, { name: "Other", slug: "other" }));
    const otherSub = await as(outsider, (tx) => createSubAccount(tx, { agencyId: other, name: "Theirs" }));
    await expect(as(owner, (tx) => addMetaAdAccount(tx, { agencyId: other, subAccountId: otherSub, userId: owner }, { adAccountId: A1, source: "agency" }))).rejects.toThrow();
    await expect(as(owner, (tx) => addMetaAdAccount(tx, { agencyId, subAccountId: otherSub, userId: owner }, { adAccountId: A1, source: "agency" }))).rejects.toThrow();
    expect(await as(owner, (tx) => listMetaAdAccounts(tx, otherSub))).toEqual([]);
  });
});

describe("All accounts: adding reports together", () => {
  const metrics = (spend: number, results: number, revenue: number, impressions = 1000): AdMetrics => ({
    spend,
    impressions,
    reach: impressions / 2,
    cpm: (spend / impressions) * 1000,
    linkClicks: 10,
    outboundClicks: 8,
    uniqueOutboundCtr: 1,
    lpv: 20,
    costPerLpv: spend / 20,
    results,
    costPerResult: results ? spend / results : null,
    revenue,
    roas: revenue / spend,
  });
  const report = (id: string, name: string, currency: string, spend: number, results: number, revenue: number): AdsReport => ({
    audience: "team",
    account: { id, name, currency, timezone: "Asia/Kolkata" },
    resultType: "purchase",
    showRoas: true,
    breakdown: [{ key: "purchase", label: "Purchases", count: results }],
    granularity: "day",
    campaignFilter: null,
    campaignCount: 1,
    range: { since: "2026-11-01", until: "2026-11-02", preset: "last_7d" },
    previousRange: { since: "2026-10-30", until: "2026-10-31" },
    totals: metrics(spend, results, revenue),
    previous: metrics(spend / 2, results, revenue / 2),
    daily: [
      { date: "2026-11-01", spend: spend / 2, results, revenue, lpv: 10, impressions: 500, outboundClicks: 4, uniqueOutboundCtr: 1 },
      { date: "2026-11-02", spend: spend / 2, results: 0, revenue: 0, lpv: 10, impressions: 500, outboundClicks: 4, uniqueOutboundCtr: 1 },
    ],
    campaigns: [{ id: `${id}-c`, name: `${name} campaign`, resultLabel: "Purchases", ...metrics(spend, results, revenue) }],
    updatedAt: "2026-11-03T00:00:00Z",
  });

  it("returns one account's report as it is", () => {
    const one = report(A1, "Clinic", "INR", 1000, 4, 8000);
    expect(combineAdsReports([one])).toEqual([{ currency: "INR", accounts: [{ id: A1, name: "Clinic" }], report: one }]);
  });

  it("sums spend, results and revenue per currency, works out costs and ROAS again, and names each campaign's account", () => {
    const groups = combineAdsReports([report(A1, "Clinic", "INR", 1000, 4, 8000), report(A3, "Course", "USD", 50, 1, 200), report(A2, "Shared", "inr", 3000, 6, 6000)]);
    expect(groups.map((g) => [g.currency, g.accounts.map((a) => a.name)])).toEqual([
      ["INR", ["Clinic", "Shared"]],
      ["USD", ["Course"]],
    ]);
    const inr = groups[0]!.report;
    expect(inr.account).toMatchObject({ id: "all", name: "2 ad accounts", currency: "INR" });
    expect(inr.totals).toMatchObject({ spend: 4000, results: 10, revenue: 14000, costPerResult: 400, roas: 3.5, impressions: 2000, cpm: 2000 });
    expect(inr.previous).toMatchObject({ spend: 2000, results: 10 });
    expect(inr.daily.map((d) => [d.date, d.spend])).toEqual([
      ["2026-11-01", 2000],
      ["2026-11-02", 2000],
    ]);
    expect(inr.breakdown).toEqual([{ key: "purchase", label: "Purchases", count: 10 }]);
    expect(inr.campaigns!.map((c) => [c.name, c.account])).toEqual([
      ["Shared campaign", "Shared"],
      ["Clinic campaign", "Clinic"],
    ]);
    expect(groups[1]!.report.totals.spend).toBe(50);
  });
});

// Keep the MetaClient import used (type of the clients above).
void MetaClient;
