/** The worker with the real database functions, and the app sending through it (fake WhatsApp socket). */
import { createAgency, createContact, createSubAccount, createWhatsAppQrChannel, deliverMessage, getConversation, listChannels, listConversations, openConversation, queueMessage } from "@asr/core";
import { withService, withUser, type UserTx } from "@asr/db";
import { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../../packages/db/test/helpers";
import { workerServer } from "../src/server";
import { SessionManager, type SocketLike } from "../src/sessions";
import { dbStore } from "../src/store";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("WhatsApp (QR) worker with the database", () => {
  it("links, keeps the login encrypted, receives into the inbox, sends from the app, tracks receipts, unlinks", async () => {
    const store = dbStore(t.admin);
    const ev = new EventEmitter();
    const sock = {
      ev: { on: (e: string, fn: (...a: unknown[]) => void) => ev.on(e, fn) },
      user: { id: "919876500000:4@s.whatsapp.net" },
      sendMessage: vi.fn(async () => ({ key: { id: "3EB0OUT1", fromMe: true } })),
      logout: vi.fn(async () => {}),
      end: vi.fn(),
    };
    const manager = new SessionManager(store, (auth) => {
      setTimeout(() => {
        (auth.creds as { registrationId: number }).registrationId = 777;
        ev.emit("creds.update", {});
        ev.emit("connection.update", { connection: "open" });
      }, 5);
      return sock as unknown as SocketLike;
    }, () => {});
    const secret = "w".repeat(40);
    const http = workerServer(manager, store, secret).listen(0);
    const env = { WHATSAPP_WORKER_URL: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, WHATSAPP_WORKER_SECRET: secret };
    Object.assign(process.env, env);
    try {
      const channelId = await as((tx) => createWhatsAppQrChannel(tx, { agencyId, subAccountId, userId: owner }));
      expect(await as((tx) => createWhatsAppQrChannel(tx, { agencyId, subAccountId, userId: owner }))).toBe(channelId);
      const res = await fetch(`${env.WHATSAPP_WORKER_URL}/sessions/${channelId}/start`, { method: "POST", headers: { authorization: `Bearer ${secret}` } });
      expect(await res.json()).toMatchObject({ status: "connected", phone: "+919876500000" });
      await new Promise((r) => setTimeout(r, 300));

      const [ch] = (await as((tx) => listChannels(tx, subAccountId))).filter((c) => c.kind === "whatsapp_qr");
      expect(ch).toMatchObject({ address: "+919876500000", settings: { status: "connected" }, lastError: null });
      expect(await store.channels()).toEqual([{ id: channelId, status: "connected" }]);

      // The login is stored encrypted and reads back.
      const rows = await t.admin.execute<{ key: string; encrypted_value: string }>(`select key, encrypted_value from whatsapp_qr_auth` as never);
      expect(rows.map((r) => r.key)).toContain("creds");
      expect(rows.find((r) => r.key === "creds")!.encrypted_value).not.toContain("registrationId");
      expect(JSON.parse((await store.read(channelId, ["creds"])).creds!).registrationId).toBe(777);

      // An incoming message lands in the inbox, creating the contact.
      ev.emit("messages.upsert", { type: "notify", messages: [{ key: { remoteJid: "919811100000@s.whatsapp.net", fromMe: false, id: "3EB0IN1" }, pushName: "Meera", message: { conversation: "Do you open on Sunday?" } }] });
      await new Promise((r) => setTimeout(r, 400));
      const [row] = await as((tx) => listConversations(tx, subAccountId, { status: "unread" }));
      expect(row).toMatchObject({ name: "Meera", unreadCount: 1, lastMessagePreview: "Do you open on Sunday?" });

      // A reply from the inbox goes out through the worker; receipts update the ticks.
      const q = await as((tx) => queueMessage(tx, { agencyId, subAccountId, userId: owner }, row!.id, { channel: "whatsapp_qr", body: "Yes, 10 to 2." }));
      expect(await server((tx) => deliverMessage(tx, q!))).toBe("sent");
      expect(sock.sendMessage).toHaveBeenCalledWith("919811100000@s.whatsapp.net", { text: "Yes, 10 to 2." });
      ev.emit("messages.update", [{ key: { id: "3EB0OUT1", fromMe: true }, update: { status: 4 } }]);
      await new Promise((r) => setTimeout(r, 400));
      const conv = (await as((tx) => getConversation(tx, subAccountId, row!.id)))!;
      expect(conv.messages.at(-1)).toMatchObject({ channel: "whatsapp_qr", direction: "outbound", status: "read", body: "Yes, 10 to 2." });

      // A contact who never wrote can be messaged too (no 24-hour window for QR).
      const contact = await as((tx) => createContact(tx, { agencyId, subAccountId, userId: owner }, { firstName: "Asha", phone: "+91 98200 00000" }));
      const convId = await as((tx) => openConversation(tx, { agencyId, subAccountId }, contact.id));
      const q2 = await as((tx) => queueMessage(tx, { agencyId, subAccountId, userId: owner }, convId, { channel: "whatsapp_qr", body: "Hello Asha" }));
      sock.sendMessage.mockResolvedValueOnce({ key: { id: "3EB0OUT2", fromMe: true } });
      expect(await server((tx) => deliverMessage(tx, q2!))).toBe("sent");

      // Unlinked from the phone: the login is wiped and the channel shows it.
      ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
      // The worker wipes the login, then marks the channel: wait for the mark (a fixed pause lost the race on a busy CI).
      await vi.waitFor(
        async () => {
          const [ch] = (await as((tx) => listChannels(tx, subAccountId))).filter((c) => c.kind === "whatsapp_qr");
          expect(ch!.settings).toMatchObject({ status: "disconnected" });
        },
        { timeout: 10_000, interval: 50 },
      );
      expect((await t.admin.execute(`select count(*)::int as n from whatsapp_qr_auth` as never))[0]).toEqual({ n: 0 });
      const [after] = (await as((tx) => listChannels(tx, subAccountId))).filter((c) => c.kind === "whatsapp_qr");
      expect(after!.settings).toMatchObject({ status: "disconnected" });
      expect(after!.lastError).toMatch(/unlinked/);
      const q3 = await as((tx) => queueMessage(tx, { agencyId, subAccountId, userId: owner }, convId, { channel: "whatsapp_qr", body: "Still there?" }));
      expect(await server((tx) => deliverMessage(tx, q3!))).toBe("failed");
    } finally {
      http.close();
      await manager.shutdown();
      delete process.env.WHATSAPP_WORKER_URL;
      delete process.env.WHATSAPP_WORKER_SECRET;
    }
  });
});
