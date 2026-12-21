/**
 * Runs the installed (patched) Baileys against a local stand-in for WhatsApp's WebSocket and hands it a retry receipt
 * from the recipient's phone (device 0, addressed by "@lid"), like the ones in production. The resend must go to that
 * device only, carrying the retry count (as WhatsApp Web and whatsmeow do). Unpatched Baileys re-sent it as a new
 * fan-out to every device instead (it asks the server for the device list first, which this stand-in never answers).
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { Socket } from "node:net";
import { Curve, decodeBinaryNode, encodeBigEndian, generateSignalPubKey, getBinaryNodeChild, getBinaryNodeChildren, KEY_BUNDLE_TYPE, type BinaryNode, type proto, type WASocket } from "@whiskeysockets/baileys";
import { afterEach, describe, expect, it } from "vitest";
import { dbAuthState } from "../src/auth-state";
import { baileysRetryPatched } from "../src/retry-log";
import { workerServer } from "../src/server";
import { makeBaileysSocket, SessionManager, type SocketLike } from "../src/sessions";
import type { WorkerStore } from "../src/store";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

/** A WebSocket server that accepts one client, never answers its handshake, and decodes what it sends. */
function fakeWhatsApp() {
  const nodes: BinaryNode[] = [];
  const sockets: Socket[] = [];
  let pending = Buffer.alloc(0);
  let first = true;
  const onPayload = async (payload: Buffer) => {
    let data = payload;
    // The first message starts with the noise header ("WA", version, dictionary) before the client hello.
    if (first && data[0] === 0x57 && data[1] === 0x41) data = data.subarray(4);
    first = false;
    while (data.length >= 3) {
      const len = data.readUIntBE(0, 3);
      const frame = data.subarray(3, 3 + len);
      data = data.subarray(3 + len);
      try {
        // Before the noise handshake finishes, frames are plain binary nodes (the client hello isn't one).
        nodes.push(await decodeBinaryNode(frame));
      } catch {
        // the client hello
      }
    }
  };
  const server: Server = createServer();
  server.on("upgrade", (req, socket: Socket) => {
    sockets.push(socket);
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      // Client frames: FIN/opcode, masked length (7, 16 or 64 bits), 4-byte mask, payload.
      while (pending.length >= 2) {
        let len = pending[1]! & 0x7f;
        let offset = 2;
        if (len === 126) (len = pending.readUInt16BE(2)), (offset = 4);
        else if (len === 127) (len = Number(pending.readBigUInt64BE(2))), (offset = 10);
        if (pending.length < offset + 4 + len) return;
        const mask = pending.subarray(offset, offset + 4);
        const payload = Buffer.from(pending.subarray(offset + 4, offset + 4 + len));
        for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i % 4]!;
        const opcode = pending[0]! & 0x0f;
        pending = pending.subarray(offset + 4 + len);
        if (opcode === 2) void onPayload(payload);
      }
    });
    socket.on("error", () => {});
  });
  return {
    nodes,
    listen: () => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port))),
    close: () => {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
}

function memoryStore(): WorkerStore {
  const kv = new Map<string, string>();
  const nothing = async () => {};
  return {
    read: async (_ch, keys) => Object.fromEntries(keys.filter((k) => kv.has(k)).map((k) => [k, kv.get(k)!])),
    write: async (_ch, values) => {
      for (const [k, v] of Object.entries(values)) v === null ? kv.delete(k) : kv.set(k, v);
    },
    clear: nothing,
    pruneSent: async () => 0,
    setState: nothing,
    channels: async () => [{ id: CH, status: "connected" }],
    inbound: nothing,
    groupInbound: nothing,
    receipt: nothing,
    inboundMedia: nothing,
  };
}

/** The keys a phone puts in a retry receipt (<keys>: identity, signed pre-key, one-time pre-key) and its registration id. */
function retryReceipt(from: string, id: string, count: number, t = String(Math.floor(Date.now() / 1000))): BinaryNode {
  const identity = Curve.generateKeyPair();
  const signed = Curve.generateKeyPair();
  const preKey = Curve.generateKeyPair();
  const signature = Curve.sign(identity.private, generateSignalPubKey(signed.public));
  return {
    tag: "receipt",
    attrs: { from, id, type: "retry", t },
    content: [
      { tag: "retry", attrs: { count: String(count), id, t, v: "1" } },
      { tag: "registration", attrs: {}, content: encodeBigEndian(12345, 4) },
      {
        tag: "keys",
        attrs: {},
        content: [
          { tag: "type", attrs: {}, content: KEY_BUNDLE_TYPE },
          { tag: "identity", attrs: {}, content: identity.public },
          { tag: "key", attrs: {}, content: [{ tag: "id", attrs: {}, content: encodeBigEndian(7, 3) }, { tag: "value", attrs: {}, content: preKey.public }] },
          {
            tag: "skey",
            attrs: {},
            content: [
              { tag: "id", attrs: {}, content: encodeBigEndian(1, 3) },
              { tag: "value", attrs: {}, content: signed.public },
              { tag: "signature", attrs: {}, content: signature },
            ],
          },
        ],
      },
    ],
  };
}

async function until<T>(get: () => T | undefined, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup) fn();
  cleanup = [];
});

const CH = "11111111-2222-4333-8444-555555555555";
const SECRET = "s".repeat(32);

describe("Baileys patch: a retry from the recipient's phone (device 0)", () => {
  it("is applied to the installed Baileys", () => {
    expect(baileysRetryPatched()).toBe(true);
  });

  it("is answered to that device only, with the retry count (no new fan-out), and shows in GET /sessions/:id/retries", async () => {
    const wa = fakeWhatsApp();
    const port = await wa.listen();
    cleanup.push(wa.close);
    const store = memoryStore();
    // A linked number: its login is in the store.
    const { state, saveCreds } = await dbAuthState(store, CH);
    state.creds.me = { id: "919000000001:7@s.whatsapp.net", lid: "100000000000001:7@lid", name: "Test" };
    await saveCreds();

    const socks: SocketLike[] = [];
    const lines: string[] = [];
    const m = new SessionManager(
      store,
      (auth, version, options) => {
        const sock = makeBaileysSocket(auth, version, options, { waWebSocketUrl: `ws://127.0.0.1:${port}`, connectTimeoutMs: 60_000 });
        socks.push(sock);
        return sock;
      },
      (line) => void lines.push(line),
    );
    cleanup.push(() => void m.shutdown());
    void m.start(CH);
    const sock = (await until(() => socks[0])) as unknown as WASocket;
    await until(() => (sock.ws.isOpen ? true : undefined));

    // The message as sent earlier (Baileys adds a messageSecret), kept for retries.
    const message: proto.IMessage = { conversation: "Test", messageContextInfo: { messageSecret: randomBytes(32) } };
    await m.sent.remember(CH, { key: { id: "3EB0RETRYTEST" }, message });

    // The phone of "200000000000002@lid" couldn't decrypt it and asks again (count 1), bringing its keys.
    // Its <retry t> is the time of the message it asks about, not now.
    sock.ws.emit("CB:receipt", retryReceipt("200000000000002@lid", "3EB0RETRYTEST", 1, "1766300000"));
    const resends = () => wa.nodes.filter((n) => n.tag === "message" && n.attrs.id === "3EB0RETRYTEST");
    const resent = await until(() => resends()[0]);

    // The resend as whatsmeow builds it: to, type, id, t (the retry's) and device_fanout, one <enc> with the count.
    // Without t WhatsApp refused every resend with smax-invalid (479).
    expect(resent.attrs).toEqual({ id: "3EB0RETRYTEST", to: "200000000000002@lid", type: "text", t: "1766300000", device_fanout: "false" });
    expect(getBinaryNodeChild(resent, "participants")).toBeUndefined();
    const encs = getBinaryNodeChildren(resent, "enc");
    expect(encs).toHaveLength(1);
    expect(encs[0]!.attrs).toMatchObject({ count: "1", type: "pkmsg" });
    // A new session (pkmsg) brings our device identity.
    expect(getBinaryNodeChild(resent, "device-identity")).toBeDefined();
    // No device-list query: a fan-out would ask the server for the recipient's devices first.
    expect(wa.nodes.some((n) => n.tag === "iq" && n.attrs.xmlns === "usync")).toBe(false);

    // The diagnostics, newest first: receipt → lookup → accepted → resend (to the asking device only).
    const server = workerServer(m, store, SECRET).listen(0);
    cleanup.push(() => server.close());
    const { port: apiPort } = server.address() as { port: number };
    expect((await fetch(`http://127.0.0.1:${apiPort}/sessions/${CH}/retries`)).status).toBe(401);
    const res = await fetch(`http://127.0.0.1:${apiPort}/sessions/${CH}/retries`, { headers: { authorization: `Bearer ${SECRET}` } });
    const body = (await res.json()) as { baileysRetryPatched: boolean; events: { step: string; id: string; detail: string }[] };
    expect(body.baileysRetryPatched).toBe(true);
    expect(body.events.map((e) => [e.step, e.id, e.detail]).reverse()).toEqual([
      ["receipt", "3EB0RETRYTEST", "from lid device 0, count 1, with keys"],
      ["accepted", "3EB0RETRYTEST", "from lid device 0"],
      ["lookup", "3EB0RETRYTEST", "copy found in memory (asked by lid)"],
      ["resend", "3EB0RETRYTEST", "to lid device 0 only, session from the receipt's keys"],
    ]);
    // Ids and kinds only: no numbers in the diagnostics or the log.
    expect(JSON.stringify(body) + lines.join("\n")).not.toMatch(/200000000000002|100000000000001|919000000001/);
    expect(lines).toContain("retry 3EB0RETRYTEST resend: to lid device 0 only, session from the receipt's keys");

    // On an existing session the resend is a plain msg: then no <device-identity>, as in whatsmeow and WhatsApp Web.
    const signal = sock.signalRepository;
    const encrypt = signal.encryptMessage.bind(signal);
    signal.encryptMessage = async (args) => ({ ...(await encrypt(args)), type: "msg" });
    sock.ws.emit("CB:receipt", retryReceipt("200000000000002@lid", "3EB0RETRYTEST", 2, "1766300000"));
    const again = await until(() => resends()[1]);
    expect(again.attrs).toMatchObject({ to: "200000000000002@lid", t: "1766300000", device_fanout: "false" });
    expect(getBinaryNodeChildren(again, "enc").map((e) => e.attrs)).toEqual([{ v: "2", type: "msg", count: "2" }]);
    expect(getBinaryNodeChild(again, "device-identity")).toBeUndefined();
  });
});
