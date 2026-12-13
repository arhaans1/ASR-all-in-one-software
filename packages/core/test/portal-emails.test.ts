import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  channelEmoji,
  connectEmailChannel,
  createAgency,
  createCommunity,
  createSubAccount,
  deliverEmail,
  getCommunity,
  saveChannel,
  savePortalSettings,
  sendStudentLink,
  updateCommunity,
  type MailMessage,
  type TransportFactory,
} from "../src";

// Courses & Community Phase 3c: portal emails use the portal's name, logo and colour (docs/COURSES.md "Portal
// branding"); groups get an icon and channels an emoji (docs/COMMUNITY.md "Group icon", "Channels").
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<m${mails.length}>` }) });
const html = (m: MailMessage | undefined) => String(m?.html ?? "");

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "Agency", slug: "agency" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  await as((tx) => connectEmailChannel(tx, { agencyId, subAccountId, userId: owner }, { address: "hi@lc.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  const [course] = await t.admin.execute<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subAccountId}, 'Glow', 'published') returning id`);
  const [contact] = await t.admin.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, email, first_name) values (${agencyId}, ${subAccountId}, 'priya@example.com', 'Priya') returning id`);
  await t.admin.execute(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subAccountId}, ${course!.id}, ${contact!.id})`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("portal emails", () => {
  it("the sign-in link carries the portal's name, logo and colour", async () => {
    await as((tx) => savePortalSettings(tx, { agencyId, subAccountId, userId: owner }, { portalName: "Glow Academy", logoUrl: "https://cdn.test/glow-logo.png", brandColor: "#0f766e" }));
    mails.length = 0;
    expect(await server((tx) => sendStudentLink(tx, subAccountId, "priya@example.com", "https://app.test", { transport }))).toBe("sent");
    const h = html(mails[0]);
    expect(h).toContain("https://cdn.test/glow-logo.png");
    expect(h.toLowerCase()).toContain("#0f766e");
    expect(h).toContain("Glow Academy");
  });

  it("other emails keep the account's usual look", async () => {
    mails.length = 0;
    const r = await server((tx) => deliverEmail(tx, { messageId: null, subAccountId, to: "priya@example.com", subject: "Your receipt", body: "Thanks for your order." }, { transport }));
    expect(r.ok).toBe(true);
    const h = html(mails[0]);
    expect(h).not.toContain("Glow Academy");
    expect(h).not.toContain("https://cdn.test/glow-logo.png");
  });
});

describe("group icons and channel emoji", () => {
  it("saves a group's icon (https only) and a channel's emoji, and \"\" clears them", async () => {
    const id = await as((tx) => createCommunity(tx, { agencyId, subAccountId, userId: owner }, "Morning circle"));
    await as((tx) => updateCommunity(tx, subAccountId, id, { name: "Morning circle", description: "", iconUrl: "https://cdn.test/sun.png" }));
    await expect(as((tx) => updateCommunity(tx, subAccountId, id, { name: "Morning circle", description: "", iconUrl: "http://cdn.test/sun.png" }))).rejects.toThrow("Use a full https:// link for the icon");
    let c = await as((tx) => getCommunity(tx, subAccountId, id));
    expect(c!.iconUrl).toBe("https://cdn.test/sun.png");
    const wins = c!.channels.find((x) => x.name === "Wins")!;
    await as((tx) => saveChannel(tx, { agencyId, subAccountId }, id, { id: wins.id, name: "Wins", teamOnly: false, emoji: "🏆" }));
    // Saving without an emoji (an older form) keeps it.
    await as((tx) => saveChannel(tx, { agencyId, subAccountId }, id, { id: wins.id, name: "Big wins", teamOnly: false }));
    c = await as((tx) => getCommunity(tx, subAccountId, id));
    expect(c!.channels.find((x) => x.id === wins.id)).toMatchObject({ name: "Big wins", emoji: "🏆" });
    await as((tx) => saveChannel(tx, { agencyId, subAccountId }, id, { id: wins.id, name: "Big wins", teamOnly: false, emoji: "" }));
    await as((tx) => updateCommunity(tx, subAccountId, id, { name: "Morning circle", description: "", iconUrl: "" }));
    c = await as((tx) => getCommunity(tx, subAccountId, id));
    expect(c!.iconUrl).toBeNull();
    expect(c!.channels.find((x) => x.id === wins.id)!.emoji).toBeNull();
  });

  it("a channel emoji is one emoji", () => {
    for (const ok of ["📣", "👍🏽", "👨‍👩‍👧", "❤️", ""]) expect(channelEmoji.safeParse(ok).success, ok).toBe(true);
    for (const bad of ["ab", "📣📣", "#", "1"]) expect(channelEmoji.safeParse(bad).success, bad).toBe(false);
  });
});
