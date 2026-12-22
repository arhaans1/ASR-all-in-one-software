import {
  connectWhatsAppChannel,
  createAgency,
  createContact,
  createSubAccount,
  createWhatsAppQrChannel,
  saveWhatsAppGroups,
  turnOffWhatsAppGroup,
} from "@asr/core";
import { contacts, messages, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../../packages/db/test/helpers";

// Sending to a WhatsApp group from its contact page (docs/CONTACTS.md "Contact page"): the buttons, the composer's
// WhatsApp tab, and the send itself against the real test database. Only the session and the WhatsApp worker are replaced.
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
vi.mock("@asr/db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@asr/db")>()), getDatabase: () => t.admin }));
const as = <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
vi.mock("@/lib/session", () => ({
  asUser: <T,>(fn: (tx: UserTx) => Promise<T>) => as(fn),
  requireModule: async () => ({ agency: { id: agencyId }, userId: owner, subAccount: { timezone: "Asia/Kolkata" } }),
}));

// Only bound by the components rendered here, never called.
vi.mock("@/app/s/[subAccountId]/conversations/actions", () => ({ setContactBlockedAction: async () => ({ ok: true }) }));
vi.mock("@/app/s/[subAccountId]/contacts/tasks/actions", () => ({ addTaskAction: async () => undefined }));

const { contactWhatsAppChannel, sendBlocker } = await import("../src/app/s/[subAccountId]/contacts/[contactId]/send-blockers");
const { MessagePanel } = await import("../src/app/s/[subAccountId]/contacts/[contactId]/composer");
const { QuickActions } = await import("../src/app/s/[subAccountId]/contacts/[contactId]/record-header-actions");
const { MobileActionBar } = await import("../src/app/s/[subAccountId]/contacts/[contactId]/record-shell");
const { sendFromContactAction } = await import("../src/app/s/[subAccountId]/contacts/[contactId]/record-actions");

const JID = "120363000000000001@g.us";
const OFF = "This group is turned off. Turn it on under Conversations → Channels → Groups.";
const on = { waGroupJid: JID, waGroupChannelId: "22222222-2222-4333-8444-555555555555", number: "+919000000002", linked: true };
const off = { ...on, waGroupChannelId: null, number: null, linked: false };
const state = { can: true, channel: true, to: null, dnd: [] as string[], blocked: false };

describe("sendBlocker for WhatsApp groups", () => {
  it("lets an active group through without a phone", () => {
    expect(sendBlocker("whatsapp", { ...state, group: on })).toBeNull();
    expect(sendBlocker("whatsapp", { ...state, group: null })).toBe("Add their phone number first (Contact info).");
  });
  it("says a turned-off group is turned off, whatever is connected", () => {
    expect(sendBlocker("whatsapp", { ...state, group: off })).toBe(OFF);
    expect(sendBlocker("whatsapp", { ...state, channel: false, group: off })).toBe(OFF);
  });
  it("says so when the group's own number isn't linked, even if another is", () => {
    expect(sendBlocker("whatsapp", { ...state, group: { ...on, linked: false } })).toContain("number in this group isn't connected");
  });
  it("still applies access, blocking and Do not disturb", () => {
    expect(sendBlocker("whatsapp", { ...state, can: false, group: on })).toContain("Ask an admin");
    expect(sendBlocker("whatsapp", { ...state, blocked: true, group: on })).toContain("blocked");
    expect(sendBlocker("whatsapp", { ...state, dnd: ["whatsapp"], group: on })).toContain("Do not disturb");
  });
  it("sends groups on WhatsApp (QR) and people on the API first", () => {
    expect(contactWhatsAppChannel(["whatsapp", "whatsapp_qr"], true)).toBe("whatsapp_qr");
    expect(contactWhatsAppChannel(["whatsapp", "whatsapp_qr"], false)).toBe("whatsapp");
    expect(contactWhatsAppChannel(["whatsapp_qr"], false)).toBe("whatsapp_qr");
    expect(contactWhatsAppChannel(["email"], false)).toBeNull();
  });
});

describe("the contact page's WhatsApp composer and buttons", () => {
  const panel = (props: Partial<Parameters<typeof MessagePanel>[0]>) =>
    renderToStaticMarkup(createElement(MessagePanel, { subAccountId: "s1", contactId: "c1", channel: "whatsapp_qr", to: null, kind: "whatsapp", ...props }));
  const text = (html: string) => html.replace(/<[^>]*>/g, "");

  it("shows an active group's composer with the number it's sent from, and no 24-hour notice", () => {
    const html = panel({ group: on });
    expect(text(html)).toContain("To: WhatsApp group · from +919000000002");
    expect(html).toContain("<textarea");
    expect(html).not.toContain("24 hours");
    expect(html).not.toContain("phone number first");
  });
  it("explains a turned-off group instead of offering a composer", () => {
    const html = panel({ group: off });
    expect(text(html)).toContain(OFF);
    expect(html).not.toContain("<textarea");
  });
  it("keeps people as they were", () => {
    expect(text(panel({ channel: "whatsapp", to: "+919811100001" }))).toContain("To +919811100001 · free text only within 24 hours");
    expect(text(panel({}))).toContain("Add their phone number first");
  });
  it("enables or greys out the header and phone bar buttons", () => {
    const render = (group: typeof on | typeof off) => {
      const send = { email: null, whatsapp: sendBlocker("whatsapp", { ...state, group }) };
      return [
        renderToStaticMarkup(createElement(QuickActions, { messageAction: null, can: { book: false }, send, more: null })),
        renderToStaticMarkup(createElement(MobileActionBar, { messageAction: null, phone: null, send, can: { book: false, block: false, blocked: false, remove: false } })),
      ];
    };
    for (const html of render(on)) expect(html).not.toContain('aria-disabled="true"');
    for (const html of render(off)) {
      expect(html).toContain('aria-disabled="true"');
      expect(html).toContain(OFF);
    }
  });
});

describe("sendFromContactAction for WhatsApp groups", () => {
  const sends: { channel: string; to: string; text: string }[] = [];
  let groupId: string;
  let qr: string;
  const scope = () => ({ agencyId, subAccountId, userId: owner });

  beforeAll(async () => {
    vi.stubEnv("APP_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("WHATSAPP_WORKER_URL", "http://worker.test");
    vi.stubEnv("WHATSAPP_WORKER_SECRET", "s".repeat(32));
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const m = String(url).match(/^http:\/\/worker\.test\/sessions\/([0-9a-f-]{36})\/send$/);
      if (!m) throw new Error(`Unexpected request to ${String(url)}`);
      sends.push({ channel: m[1]!, ...(JSON.parse(String(init?.body)) as { to: string; text: string }) });
      return Response.json({ id: `3EB0${sends.length}` });
    });
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Fit Studio" }));
    // Both the API and a linked (QR) number.
    const meta = (async () => Response.json({ id: "1234567890", display_phone_number: "+91 90000 00009", verified_name: "Fit Studio" })) as unknown as typeof fetch;
    await as((tx) => connectWhatsAppChannel(tx, scope(), { phoneNumberId: "1234567890", accessToken: "EAAG".padEnd(40, "x"), appSecret: "app_secret_123456" }, meta));
    qr = (await as((tx) => createWhatsAppQrChannel(tx, scope())))!;
    await as((tx) => saveWhatsAppGroups(tx, scope(), qr, [{ jid: JID, name: "Zumba batch" }]));
    groupId = (await t.admin.select({ id: contacts.id, jid: contacts.waGroupJid }).from(contacts)).find((c) => c.jid === JID)!.id;
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await t?.cleanup();
  });

  it("sends from the number in the group, even when the API was asked for", async () => {
    expect(await sendFromContactAction(subAccountId, groupId, { channel: "whatsapp_qr", body: "Class at 6" })).toMatchObject({ ok: true, data: { status: "sent" } });
    expect(await sendFromContactAction(subAccountId, groupId, { channel: "whatsapp", body: "Bring water" })).toMatchObject({ ok: true, data: { status: "sent" } });
    expect(sends).toEqual([
      { channel: qr, to: JID, text: "Class at 6" },
      { channel: qr, to: JID, text: "Bring water" },
    ]);
    const rows = await t.admin.select({ channel: messages.channel, from: messages.messagingChannelId }).from(messages);
    expect(rows).toEqual([{ channel: "whatsapp_qr", from: qr }, { channel: "whatsapp_qr", from: qr }]);
  });

  it("leaves people on the API, with its 24-hour rule", async () => {
    const person = (await as((tx) => createContact(tx, scope(), { firstName: "Asha", phone: "+919811100001" }))).id;
    const res = await sendFromContactAction(subAccountId, person, { channel: "whatsapp", body: "Hi" });
    expect(res).toMatchObject({ error: expect.stringContaining("within 24 hours") });
    expect(sends).toHaveLength(2);
  });

  it("refuses a group that's turned off, saying how to turn it on", async () => {
    await as((tx) => turnOffWhatsAppGroup(tx, scope(), groupId));
    for (const channel of ["whatsapp", "whatsapp_qr"] as const) {
      expect(await sendFromContactAction(subAccountId, groupId, { channel, body: "Hello" })).toEqual({ error: OFF });
    }
    expect(sends).toHaveLength(2);
  });
});
