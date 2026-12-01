import { EventEmitter } from "node:events";
import { DisconnectReason, initAuthCreds } from "@whiskeysockets/baileys";
import { describe, expect, it, vi } from "vitest";
import { dbAuthState } from "../src/auth-state";
import { messageText, phoneFromJid, SessionManager, type SocketLike } from "../src/sessions";
import { workerServer } from "../src/server";
import type { WorkerStore } from "../src/store";

const CH = "11111111-2222-4333-8444-555555555555";

/** Waits until a check passes (CI machines can be slow). */
async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function memoryStore() {
  const kv = new Map<string, string>();
  const calls = { states: [] as unknown[][], inbound: [] as unknown[][], receipts: [] as unknown[][], cleared: 0 };
  const store: WorkerStore = {
    read: async (ch, keys) => Object.fromEntries(keys.filter((k) => kv.has(`${ch}:${k}`)).map((k) => [k, kv.get(`${ch}:${k}`)!])),
    write: async (ch, values) => {
      for (const [k, v] of Object.entries(values)) v === null ? kv.delete(`${ch}:${k}`) : kv.set(`${ch}:${k}`, v);
    },
    clear: async (ch) => {
      calls.cleared += 1;
      for (const k of [...kv.keys()]) if (k.startsWith(`${ch}:`)) kv.delete(k);
    },
    setState: async (...a) => void calls.states.push(a),
    channels: async () => [{ id: CH, status: "connected" }],
    inbound: async (...a) => void calls.inbound.push(a),
    receipt: async (...a) => void calls.receipts.push(a),
  };
  return { store, kv, calls };
}

function fakeSocket() {
  const ev = new EventEmitter();
  const sock = {
    ev: { on: (e: string, fn: (...a: unknown[]) => void) => ev.on(e, fn) },
    user: null as { id: string } | null,
    sendMessage: vi.fn(async (jid: string) => ({ key: { id: `MSG-${jid.split("@")[0]}`, remoteJid: jid, fromMe: true } })),
    logout: vi.fn(async () => ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: DisconnectReason.loggedOut } } } })),
    end: vi.fn(),
    emit: (e: string, payload: unknown) => ev.emit(e, payload),
  };
  return sock;
}

describe("WhatsApp (QR) sessions", () => {
  it("shows a QR, connects, records inbound messages and receipts, and sends", async () => {
    const { store, calls } = memoryStore();
    const socks: ReturnType<typeof fakeSocket>[] = [];
    const m = new SessionManager(store, () => {
      const s = fakeSocket();
      socks.push(s);
      setTimeout(() => s.emit("connection.update", { qr: "2@QRDATA" }), 5);
      return s as unknown as SocketLike;
    }, () => {});
    expect(await m.start(CH)).toMatchObject({ status: "qr", qr: "2@QRDATA" });
    const s = socks[0]!;
    s.user = { id: "919876543210:7@s.whatsapp.net" };
    s.emit("connection.update", { connection: "open" });
    await until(() => calls.states.length > 0 && m.snapshot(CH).status === "connected" && calls.states.at(-1)![1] === "connected");
    expect(m.snapshot(CH)).toMatchObject({ status: "connected", phone: "+919876543210", qr: null });
    expect(calls.states.at(-1)).toEqual([CH, "connected", "+919876543210", null]);

    s.emit("messages.upsert", {
      type: "notify",
      messages: [
        { key: { remoteJid: "919811122233@s.whatsapp.net", fromMe: false, id: "IN1" }, pushName: "Priya", message: { conversation: "Hi, I filled the form" } },
        { key: { remoteJid: "120363@g.us", fromMe: false, id: "G1" }, message: { conversation: "group chatter" } },
        { key: { remoteJid: "919811122233@s.whatsapp.net", fromMe: true, id: "OWN" }, message: { conversation: "sent from phone" } },
        { key: { remoteJid: "919811122233@s.whatsapp.net", fromMe: false, id: "IN2" }, message: { imageMessage: { caption: "my report" } } },
      ],
    });
    await until(() => calls.inbound.length === 2);
    expect(calls.inbound).toEqual([
      [CH, "+919811122233", "Priya", "Hi, I filled the form", "IN1"],
      [CH, "+919811122233", null, "my report", "IN2"],
    ]);

    expect(await m.send(CH, "+91 98111 22233", "Thank you for your enquiry")).toBe("MSG-919811122233");
    expect(s.sendMessage).toHaveBeenCalledWith("919811122233@s.whatsapp.net", { text: "Thank you for your enquiry" });
    await expect(m.send(CH, "123", "x")).rejects.toThrow("country code");
    s.emit("messages.update", [{ key: { id: "MSG-919811122233", fromMe: true }, update: { status: 3 } }, { key: { id: "MSG-919811122233", fromMe: true }, update: { status: 4 } }]);
    await until(() => calls.receipts.length === 2);
    expect(calls.receipts).toEqual([["MSG-919811122233", "delivered"], ["MSG-919811122233", "read"]]);
  });

  it("reconnects after a drop, and forgets the session when unlinked from the phone", async () => {
    const { store, calls, kv } = memoryStore();
    const socks: ReturnType<typeof fakeSocket>[] = [];
    const m = new SessionManager(store, () => {
      const s = fakeSocket();
      s.user = { id: "919000000001@s.whatsapp.net" };
      socks.push(s);
      setTimeout(() => s.emit("connection.update", { connection: "open" }), 5);
      return s as unknown as SocketLike;
    }, () => {});
    await m.start(CH);
    socks[0]!.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: DisconnectReason.restartRequired } } } });
    await until(() => socks.length === 2 && m.snapshot(CH).status === "connected");
    kv.set(`${CH}:creds`, "{}");
    socks[1]!.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: DisconnectReason.loggedOut } } } });
    await until(() => kv.size === 0 && calls.states.at(-1)![1] === "disconnected");
    expect(m.snapshot(CH).status).toBe("disconnected");
    expect(kv.size).toBe(0);
    expect(calls.states.at(-1)![1]).toBe("disconnected");
    await expect(m.send(CH, "+919811122233", "x")).rejects.toThrow("isn't linked");
  });

  it("keeps the WhatsApp login (credentials and keys) in the store, buffers included", async () => {
    const { store } = memoryStore();
    const a = await dbAuthState(store, CH);
    (a.state.creds as { registrationId: number }).registrationId = 4242;
    await a.saveCreds();
    await a.state.keys.set({ "pre-key": { "1": { public: Buffer.from([1, 2, 3]), private: Buffer.from([4, 5, 6]) } } });
    const b = await dbAuthState(store, CH);
    expect(b.state.creds.registrationId).toBe(4242);
    const got = await b.state.keys.get("pre-key", ["1", "2"]);
    expect(Buffer.from(got["1"]!.public).equals(Buffer.from([1, 2, 3]))).toBe(true);
    expect(got["2"]).toBeUndefined();
    await b.state.keys.set({ "pre-key": { "1": null } });
    expect(await b.state.keys.get("pre-key", ["1"])).toEqual({});
    expect(initAuthCreds().noiseKey).toBeDefined();
  });

  it("reads phone numbers and message text", () => {
    expect(phoneFromJid("14155550123:3@s.whatsapp.net")).toBe("+14155550123");
    expect(messageText({ message: { extendedTextMessage: { text: "link here" } } })).toBe("link here");
    expect(messageText({ message: { audioMessage: {} } })).toBe("[Voice message]");
    expect(messageText({ message: { protocolMessage: {} } })).toBeNull();
  });
});

describe("worker HTTP API", () => {
  it("needs the secret, only starts known channels, and sends", async () => {
    const { store } = memoryStore();
    const m = new SessionManager(store, () => {
      const s = fakeSocket();
      s.user = { id: "919000000002@s.whatsapp.net" };
      setTimeout(() => s.emit("connection.update", { connection: "open" }), 5);
      return s as unknown as SocketLike;
    }, () => {});
    const secret = "s".repeat(32);
    const server = workerServer(m, store, secret).listen(0);
    const port = (server.address() as { port: number }).port;
    const call = (method: string, path: string, body?: unknown, auth = secret) =>
      fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${auth}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    try {
      expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
      expect((await call("GET", `/sessions/${CH}`, undefined, "wrong")).status).toBe(401);
      expect((await call("POST", `/sessions/99999999-2222-4333-8444-555555555555/start`, {})).status).toBe(404);
      expect(await (await call("POST", `/sessions/${CH}/start`, {})).json()).toMatchObject({ status: "connected", phone: "+919000000002" });
      expect(await (await call("POST", `/sessions/${CH}/send`, { to: "+919811122233", text: "Thank you for your enquiry" })).json()).toEqual({ id: "MSG-919811122233" });
      expect((await call("POST", `/sessions/${CH}/send`, { to: "+919811122233", text: "" })).status).toBe(422);
      expect(await (await call("POST", `/sessions/${CH}/logout`, {})).json()).toEqual({ ok: true });
      expect(await (await call("GET", `/sessions/${CH}`)).json()).toMatchObject({ status: "disconnected" });
    } finally {
      server.close();
    }
  });
});
