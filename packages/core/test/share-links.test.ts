import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, listShareLinks, shareLinksForContact, verifyTriggerLinkToken } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agent: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agent = await t.createUser("agent@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR Media", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: agent, role: "user", modules: ["conversations", "payments", "calendars"] },
    { subAccountId: otherSub, agencyId, userId: outsider, role: "user", modules: ["conversations", "payments", "calendars", "funnels", "webinars"] },
  ]);
  const ids = { a: agencyId, s: subAccountId };
  await t.admin.execute(`
    insert into public.products (agency_id, sub_account_id, name, amount, status) values
      ('${ids.a}', '${ids.s}', 'Whitening kit', 99900, 'active'),
      ('${ids.a}', '${ids.s}', 'Old offer', 1000, 'archived'),
      ('${ids.a}', '${otherSub}', 'Not ours', 1000, 'active');
    insert into public.calendars (agency_id, sub_account_id, name, status) values
      ('${ids.a}', '${ids.s}', 'Free consultation', 'active'),
      ('${ids.a}', '${ids.s}', 'Paused', 'paused');
    insert into public.forms (agency_id, sub_account_id, name) values ('${ids.a}', '${ids.s}', 'Contact us');
    insert into public.pages (agency_id, sub_account_id, title, slug, content, published_content, published_at) values
      ('${ids.a}', '${ids.s}', 'Home', 'home', '{}', '{}', now()),
      ('${ids.a}', '${ids.s}', 'Draft page', 'draft', '{}', null, null);
    insert into public.webinars (agency_id, sub_account_id, title, status) values
      ('${ids.a}', '${ids.s}', 'Smile masterclass', 'published'),
      ('${ids.a}', '${ids.s}', 'Not ready', 'draft');
    insert into public.trigger_links (agency_id, sub_account_id, name, slug, destination_url) values
      ('${ids.a}', '${ids.s}', 'Price list', 'price-list', 'https://example.com/prices');
  `);
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Insert a link (conversations)", () => {
  it("lists the account's live checkout, booking, form, page and webinar links with their public paths", async () => {
    const links = await as(owner, (tx) => listShareLinks(tx, subAccountId));
    const byKind = (k: string) => links.filter((l) => l.kind === k).map((l) => [l.name, l.path]);
    expect(byKind("product")).toEqual([["Whitening kit", expect.stringMatching(/^\/pay\/[0-9a-f-]{36}$/)]]);
    expect(byKind("calendar")).toEqual([["Free consultation", expect.stringMatching(/^\/book\/[0-9a-f-]{36}$/)]]);
    expect(byKind("form")).toEqual([["Contact us", expect.stringMatching(/^\/f\/[0-9a-f-]{36}$/)]]);
    expect(byKind("page")).toEqual([["Home", `/p/${subAccountId}/home`]]);
    expect(byKind("webinar")).toEqual([["Smile masterclass", expect.stringMatching(/^\/w\/[0-9a-f-]{36}$/)]]);
    expect(byKind("trigger_link")).toEqual([["Price list", expect.stringMatching(/^\/l\//)]]);
  });

  it("signs each trigger link for the conversation's contact, so the click is recorded on them", async () => {
    const links = await as(owner, (tx) => listShareLinks(tx, subAccountId));
    const trigger = links.find((l) => l.kind === "trigger_link")!;
    const contactId = "11111111-2222-4333-8444-555555555555";
    expect(verifyTriggerLinkToken(trigger.path.slice(3))).toEqual({ linkId: trigger.id, contactId: null });
    const mine = shareLinksForContact(links, contactId);
    expect(verifyTriggerLinkToken(mine.find((l) => l.kind === "trigger_link")!.path.slice(3))).toEqual({ linkId: trigger.id, contactId });
    // Other links are unchanged; without a contact nothing changes.
    expect(mine.filter((l) => l.kind !== "trigger_link")).toEqual(links.filter((l) => l.kind !== "trigger_link"));
    expect(shareLinksForContact(links, null)).toBe(links);
  });

  it("only shows links from modules the person can open, and never another account's", async () => {
    const links = await as(agent, (tx) => listShareLinks(tx, subAccountId));
    expect(links.map((l) => l.kind).sort()).toEqual(["calendar", "product"]);
    expect(await as(outsider, (tx) => listShareLinks(tx, subAccountId))).toEqual([]);
  });
});
