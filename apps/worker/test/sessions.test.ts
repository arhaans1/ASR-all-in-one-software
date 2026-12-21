import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { DisconnectReason, initAuthCreds, proto, type WAMessageKey } from "@whiskeysockets/baileys";
import { describe, expect, it, vi } from "vitest";
import { dbAuthState } from "../src/auth-state";
import { SENT_KEEP_DAYS, SentMessages } from "../src/sent-messages";
import { fileContent, GROUP_QUEUE_MAX, MAX_LINKED_RETRIES, recipientJid, MAX_UNLINKED_RETRIES, mediaRef, messageText, openMediaRef, phoneFromJid, SessionManager, type MediaDownloader, type SocketLike, type SocketOptions } from "../src/sessions";
import { workerServer } from "../src/server";
import type { WorkerStore } from "../src/store";

const CH = "11111111-2222-4333-8444-555555555555";
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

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
  /** When each key was last written (pruneSent goes by it, like updated_at in the database). */
  const written = new Map<string, number>();
  const calls = { states: [] as unknown[][], inbound: [] as unknown[][], receipts: [] as unknown[][], media: [] as unknown[][], groups: [] as unknown[][], cleared: 0 };
  const store: WorkerStore = {
    read: async (ch, keys) => Object.fromEntries(keys.filter((k) => kv.has(`${ch}:${k}`)).map((k) => [k, kv.get(`${ch}:${k}`)!])),
    write: async (ch, values) => {
      for (const [k, v] of Object.entries(values)) {
        if (v === null) kv.delete(`${ch}:${k}`);
        else kv.set(`${ch}:${k}`, v), written.set(`${ch}:${k}`, Date.now());
      }
    },
    pruneSent: async (days) => {
      let n = 0;
      for (const k of [...kv.keys()]) {
        if (k.split(":")[1]!.startsWith("sent-msg-") && written.get(k)! < Date.now() - days * 86_400_000) kv.delete(k), (n += 1);
      }
      return n;
    },
    clear: async (ch) => {
      calls.cleared += 1;
      for (const k of [...kv.keys()]) if (k.startsWith(`${ch}:`)) kv.delete(k);
    },
    setState: async (...a) => void calls.states.push(a),
    channels: async () => [{ id: CH, status: "connected" }],
    inbound: async (...a) => void calls.inbound.push(a),
    receipt: async (...a) => void calls.receipts.push(a),
    inboundMedia: async (...a) => void calls.media.push(a),
    groupInbound: async (...a) => void calls.groups.push(a),
  };
  return { store, kv, written, calls };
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
        { key: { remoteJid: "120363@g.us", fromMe: false, id: "G1", participant: "919822233344@s.whatsapp.net" }, pushName: "Ravi", message: { conversation: "group chatter" } },
        { key: { remoteJid: "120363@g.us", fromMe: false, id: "G2", participant: "1234567@lid" }, message: { conversation: "someone hidden" } },
        { key: { remoteJid: "status@broadcast", fromMe: false, id: "S1" }, message: { conversation: "a status" } },
        { key: { remoteJid: "88990011223344@lid", remoteJidAlt: "919833344455@s.whatsapp.net", fromMe: false, id: "LID1" }, pushName: "Asha", message: { conversation: "Hello from a private id chat" } },
        { key: { remoteJid: "77665544332211@lid", fromMe: false, id: "LID2" }, message: { conversation: "no phone shared" } },
        { key: { remoteJid: "919811122233@s.whatsapp.net", fromMe: true, id: "OWN" }, message: { conversation: "sent from phone" } },
        { key: { remoteJid: "919811122233@s.whatsapp.net", fromMe: false, id: "IN2" }, message: { imageMessage: { caption: "my report" } } },
      ],
    });
    await until(() => calls.inbound.length === 3);
    // A chat addressed by WhatsApp's private id ("@lid") arrives with its phone number; one without a number is skipped.
    expect(calls.inbound).toEqual([
      [CH, "+919811122233", "Priya", "Hi, I filled the form", "IN1"],
      [CH, "+919833344455", "Asha", "Hello from a private id chat", "LID1"],
      [CH, "+919811122233", null, "my report", "IN2"],
    ]);
    // Group messages go to the app with the sender (their number when WhatsApp shares it); status updates don't.
    expect(calls.groups).toEqual([
      [CH, "120363@g.us", "+919822233344", "Ravi", "group chatter", "G1"],
      [CH, "120363@g.us", null, null, "someone hidden", "G2"],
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

  it("stops retrying: a never-linked number after a few expired QR batches, a linked one after many drops", async () => {
    const drop = { connection: "close", lastDisconnect: { error: { output: { statusCode: DisconnectReason.timedOut } } } };
    // Never linked: every socket shows a QR, then the QR batch expires.
    {
      const { store, calls } = memoryStore();
      const socks: ReturnType<typeof fakeSocket>[] = [];
      const m = new SessionManager(store, () => {
        const s = fakeSocket();
        socks.push(s);
        setTimeout(() => s.emit("connection.update", { qr: `2@QR${socks.length}` }), 1);
        setTimeout(() => s.emit("connection.update", drop), 3);
        return s as unknown as SocketLike;
      }, () => {}, () => 1);
      await m.start(CH);
      await until(() => calls.states.at(-1)?.[1] === "disconnected", 5000);
      expect(socks).toHaveLength(MAX_UNLINKED_RETRIES + 1);
      expect(calls.states.at(-1)).toEqual([CH, "disconnected", null, expect.stringContaining("wasn't scanned in time")]);
      expect(calls.cleared).toBe(1);
      expect(m.snapshot(CH).status).toBe("disconnected");
      await new Promise((r) => setTimeout(r, 30));
      expect(socks).toHaveLength(MAX_UNLINKED_RETRIES + 1); // no more attempts
    }
    // Linked before (saved login): keeps trying much longer, then keeps the login for Reconnect.
    {
      const { store, calls, kv } = memoryStore();
      kv.set(`${CH}:creds`, JSON.stringify({ ...initAuthCreds(), me: { id: "919000000002:3@s.whatsapp.net" } }));
      const socks: ReturnType<typeof fakeSocket>[] = [];
      const m = new SessionManager(store, () => {
        const s = fakeSocket();
        socks.push(s);
        setTimeout(() => s.emit("connection.update", drop), 2);
        return s as unknown as SocketLike;
      }, () => {}, () => 1);
      await m.start(CH);
      await until(() => calls.states.at(-1)?.[1] === "disconnected", 10000);
      expect(socks).toHaveLength(MAX_LINKED_RETRIES + 1);
      expect(calls.states.at(-1)).toEqual([CH, "disconnected", null, expect.stringContaining("click Reconnect")]);
      expect(calls.cleared).toBe(0);
      expect(kv.has(`${CH}:creds`)).toBe(true);
      expect(calls.states.some((st) => String(st[3]).includes(`attempt ${MAX_LINKED_RETRIES}`))).toBe(true);
    }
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

  it("sends files: downloads each signed link, photo/document/voice as WhatsApp media, caption on the first", async () => {
    const { store } = memoryStore();
    const socks: ReturnType<typeof fakeSocket>[] = [];
    const m = new SessionManager(store, () => {
      const s = fakeSocket();
      s.user = { id: "919000000003@s.whatsapp.net" };
      socks.push(s);
      setTimeout(() => s.emit("connection.update", { connection: "open" }), 5);
      return s as unknown as SocketLike;
    }, () => {});
    await m.start(CH);
    const fetched: string[] = [];
    const files: Record<string, Response | (() => Response)> = {
      "https://store.test/a.jpg?token=1": () => new Response(Buffer.from("JPEGDATA")),
      "https://store.test/p.pdf?token=2": () => new Response(Buffer.from("%PDF-1.4")),
      "https://store.test/v.ogg?token=3": () => new Response(Buffer.from("OggS")),
      "https://store.test/gone.pdf": () => new Response("expired", { status: 400 }),
      "https://store.test/big.mp4": () => new Response("x", { headers: { "content-length": String(17 * 1024 * 1024) } }),
    };
    const f = (async (url: URL) => (fetched.push(String(url)), (files[String(url)] as () => Response)())) as unknown as typeof fetch;
    const s = socks[0]!;
    const id = await m.sendFiles(CH, "+91 98111 22233", "Your report and price list", [
      { url: "https://store.test/a.jpg?token=1", filename: "report.jpg", contentType: "image/jpeg" },
      { url: "https://store.test/p.pdf?token=2", filename: "Price list.pdf", contentType: "application/pdf" },
    ], f);
    expect(id).toBe("MSG-919811122233");
    expect(s.sendMessage.mock.calls).toEqual([
      ["919811122233@s.whatsapp.net", { image: Buffer.from("JPEGDATA"), mimetype: "image/jpeg", caption: "Your report and price list" }],
      ["919811122233@s.whatsapp.net", { document: Buffer.from("%PDF-1.4"), mimetype: "application/pdf", fileName: "Price list.pdf" }],
    ]);
    // A voice note can't carry a caption: the text goes first, on its own.
    s.sendMessage.mockClear();
    await m.sendFiles(CH, "+919811122233", "Listen to this", [{ url: "https://store.test/v.ogg?token=3", filename: "note.ogg", contentType: "audio/ogg" }], f);
    expect(s.sendMessage.mock.calls).toEqual([
      ["919811122233@s.whatsapp.net", { text: "Listen to this" }],
      ["919811122233@s.whatsapp.net", { audio: Buffer.from("OggS"), mimetype: "audio/ogg; codecs=opus", ptt: true }],
    ]);
    // Nothing is sent when any file can't be read: expired link, too big, not https.
    s.sendMessage.mockClear();
    const ok = { url: "https://store.test/a.jpg?token=1", filename: "a.jpg", contentType: "image/jpeg" };
    await expect(m.sendFiles(CH, "+919811122233", "", [ok, { url: "https://store.test/gone.pdf", filename: "gone.pdf", contentType: "application/pdf" }], f)).rejects.toThrow("link may have expired");
    await expect(m.sendFiles(CH, "+919811122233", "", [{ url: "https://store.test/big.mp4", filename: "big.mp4", contentType: "video/mp4" }], f)).rejects.toThrow("16 MB");
    const before = fetched.length;
    await expect(m.sendFiles(CH, "+919811122233", "", [{ url: "http://169.254.169.254/latest", filename: "x", contentType: "text/plain" }], f)).rejects.toThrow("Couldn't read the file");
    expect(fetched.length).toBe(before);
    expect(s.sendMessage).not.toHaveBeenCalled();
    expect(fileContent({ url: "", filename: "clip.mp4", contentType: "video/mp4", data: Buffer.from("v") }, "")).toEqual({ video: Buffer.from("v"), mimetype: "video/mp4" });
    expect(fileContent({ url: "", filename: "photo.heic", contentType: "image/heic", data: Buffer.from("h") }, "c")).toMatchObject({ document: Buffer.from("h"), fileName: "photo.heic", caption: "c" });
  });

  it("incoming photos, voice notes and documents: a sealed reference for the app to fetch the file later", async () => {
    const { store, calls } = memoryStore();
    const socks: ReturnType<typeof fakeSocket>[] = [];
    const m = new SessionManager(store, () => {
      const s = fakeSocket();
      s.user = { id: "919000000004@s.whatsapp.net" };
      socks.push(s);
      setTimeout(() => s.emit("connection.update", { connection: "open" }), 5);
      return s as unknown as SocketLike;
    }, () => {});
    await m.start(CH);
    const key = Buffer.from("k".repeat(32));
    socks[0]!.emit("messages.upsert", {
      type: "notify",
      messages: [
        { key: { remoteJid: "919811122233@s.whatsapp.net", fromMe: false, id: "IMG1" }, message: { imageMessage: { caption: "my report", mimetype: "image/jpeg", mediaKey: key, directPath: "/v/t62/abc", url: "https://mmg.whatsapp.net/abc", fileLength: 1234, jpegThumbnail: Buffer.alloc(5000), contextInfo: { quotedMessage: { conversation: "long quoted text" } } } } },
        { key: { remoteJid: "919811122233@s.whatsapp.net", fromMe: false, id: "DOC1" }, message: { documentWithCaptionMessage: { message: { documentMessage: { caption: "signed form", mimetype: "application/pdf", fileName: "form.pdf", mediaKey: key, directPath: "/v/t62/doc" } } } } },
        { key: { remoteJid: "919811122233@s.whatsapp.net", fromMe: false, id: "TXT1" }, message: { conversation: "no file here" } },
      ],
    });
    await until(() => calls.inbound.length === 3 && calls.media.length === 2);
    expect(calls.inbound.map((c) => c[3])).toEqual(["my report", "signed form", "no file here"]);
    const [img, doc] = calls.media as [string, string, { kind: string; mimeType: string; filename: string | null; raw: string }][];
    expect([img![1], img![2].kind, img![2].mimeType, img![2].filename]).toEqual(["IMG1", "image", "image/jpeg", null]);
    expect([doc![1], doc![2].kind, doc![2].filename]).toEqual(["DOC1", "document", "form.pdf"]);
    // Sealed (not readable as plain JSON), and opens to just what's needed to download (no thumbnail or quotes).
    expect(img![2].raw).not.toContain("directPath");
    const opened = openMediaRef(img![2].raw)!;
    expect(Object.keys(opened).sort()).toEqual(["directPath", "fileLength", "mediaKey", "mimetype", "url"]);
    expect(Buffer.isBuffer(opened.mediaKey) && (opened.mediaKey as Buffer).equals(key)).toBe(true);
    expect(openMediaRef("not sealed")).toBeNull();
    expect(mediaRef({ message: { imageMessage: { caption: "no key" } } })).toBeNull();
  });

  it("reads phone numbers and message text", () => {
    expect(phoneFromJid("14155550123:3@s.whatsapp.net")).toBe("+14155550123");
    expect(messageText({ message: { extendedTextMessage: { text: "link here" } } })).toBe("link here");
    expect(messageText({ message: { audioMessage: {} } })).toBe("[Voice message]");
    expect(messageText({ message: { protocolMessage: {} } })).toBeNull();
  });
});

describe("WhatsApp (QR) retries: copies of sent messages", () => {
  /** A linked manager whose fake socket returns what real Baileys does: the key and the message as sent. */
  async function linked(store: WorkerStore, log = vi.fn(), warn = vi.fn()) {
    const socks: ReturnType<typeof fakeSocket>[] = [];
    const options: SocketOptions[] = [];
    let n = 0;
    const m = new SessionManager(store, (_auth, _version, o) => {
      const s = fakeSocket();
      s.user = { id: "919000000003@s.whatsapp.net" };
      s.sendMessage.mockImplementation(async (jid: string, content?: unknown) => {
        const c = content as { text?: string; caption?: string; image?: Buffer; document?: Buffer; fileName?: string };
        const message = c.text !== undefined
          ? proto.Message.fromObject({ extendedTextMessage: { text: c.text } })
          : c.image
            ? proto.Message.fromObject({ imageMessage: { caption: c.caption ?? "", mimetype: "image/jpeg", mediaKey: Buffer.from("KEY1"), fileLength: c.image.length } })
            : proto.Message.fromObject({ documentMessage: { fileName: c.fileName ?? "", mimetype: "application/pdf", mediaKey: Buffer.from("KEY2") } });
        return { key: { id: `3EB0${++n}`, remoteJid: jid, fromMe: true }, message };
      });
      socks.push(s);
      options.push(o!);
      setTimeout(() => s.emit("connection.update", { connection: "open" }), 5);
      return s as unknown as SocketLike;
    }, log, undefined, undefined, warn);
    await m.start(CH);
    await until(() => m.snapshot(CH).status === "connected");
    return { m, sock: socks[0]!, getMessage: (key: WAMessageKey) => options[0]!.getMessage(key), log, warn };
  }

  it("send keeps a copy; getMessage returns that exact message when the phone asks by its @lid", async () => {
    const { store, kv } = memoryStore();
    const { m, sock, getMessage, log, warn } = await linked(store);
    const id = await m.send(CH, "+91 98111 22233", "Your appointment is at 5 pm");
    expect(sock.sendMessage.mock.calls[0]![0]).toBe("919811122233@s.whatsapp.net");
    const sent = (await sock.sendMessage.mock.results[0]!.value) as { message: proto.IMessage };
    expect(kv.has(`${CH}:sent-msg-${id}`)).toBe(true);
    // Encrypted at rest by the real store; here: the stored copy is protobuf, not the text.
    expect(kv.get(`${CH}:sent-msg-${id}`)).not.toContain("appointment");

    // The retry receipt names the person's private id, not the number we sent to.
    expect(await getMessage({ id, remoteJid: "205783412345678@lid", fromMe: true })).toBe(sent.message);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`^sent ${id} \\(pn\\) in \\d+ ms$`)));
    expect(log).toHaveBeenCalledWith(`retry ${id} (lid): copy found in memory`);
    // Logs carry ids and kinds only: no text, no numbers.
    for (const [msg] of [...log.mock.calls, ...warn.mock.calls]) expect(String(msg)).not.toMatch(/appointment|9811122233|205783412345678/);

    // After a restart the copy comes from the store: the same message, byte for byte.
    const again = await linked(store);
    const fromStore = await again.getMessage({ id, remoteJid: "205783412345678@lid", fromMe: true });
    expect(proto.Message.encode(fromStore!).finish()).toEqual(proto.Message.encode(sent.message).finish());
    expect(fromStore?.extendedTextMessage?.text).toBe("Your appointment is at 5 pm");
    expect(again.log).toHaveBeenCalledWith(`retry ${id} (lid): copy found in the database`);
  });

  it("sendFiles keeps a copy of each message it sends (caption text and every file)", async () => {
    const { store, kv } = memoryStore();
    const { m, sock, getMessage } = await linked(store);
    const f = (async (url: URL) => new Response(Buffer.from(String(url).includes("jpg") ? "JPEGDATA" : "%PDF-1.4"))) as unknown as typeof fetch;
    await m.sendFiles(CH, "+919811122233", "Your report", [
      { url: "https://store.test/a.jpg", filename: "report.jpg", contentType: "image/jpeg" },
      { url: "https://store.test/p.pdf", filename: "Price list.pdf", contentType: "application/pdf" },
    ], f);
    const results = await Promise.all(sock.sendMessage.mock.results.map((r) => r.value as Promise<{ key: { id: string }; message: proto.IMessage }>));
    expect(results).toHaveLength(2);
    for (const r of results) {
      expect(kv.has(`${CH}:sent-msg-${r.key.id}`)).toBe(true);
      expect(await getMessage({ id: r.key.id, remoteJid: "205783412345678@lid" })).toBe(r.message);
    }
    expect(results[0]!.message.imageMessage?.caption).toBe("Your report");
    // From the store, media keys (Buffers) intact.
    const again = await linked(store);
    const doc = await again.getMessage({ id: results[1]!.key.id, remoteJid: "919811122233@s.whatsapp.net" });
    expect(Buffer.from(doc!.documentMessage!.mediaKey!).toString()).toBe("KEY2");
  });

  it("an unknown id, or another channel's message, gives undefined (and a warning)", async () => {
    const { store } = memoryStore();
    const { m, getMessage, warn } = await linked(store);
    expect(await getMessage({ id: "NOPE", remoteJid: "205783412345678@lid" })).toBeUndefined();
    expect(warn).toHaveBeenCalledWith("retry NOPE (lid): no copy kept, can't resend");
    expect(await getMessage({ remoteJid: "205783412345678@lid" })).toBeUndefined();
    const id = await m.send(CH, "+919811122233", "hello");
    expect(await m.sent.get("99999999-2222-4333-8444-555555555555", { id })).toBeUndefined();
  });

  it("a copy that can't be saved doesn't fail the send", async () => {
    const { store } = memoryStore();
    const write = store.write;
    store.write = async (ch, values) => (Object.keys(values).some((k) => k.startsWith("sent-msg-")) ? Promise.reject(new Error("db down")) : write(ch, values));
    const { m, getMessage, warn } = await linked(store);
    const id = await m.send(CH, "+919811122233", "hello");
    expect(warn).toHaveBeenCalledWith(`sent ${id}: couldn't save a copy for retries`, "db down");
    expect(await getMessage({ id, remoteJid: "1@lid" })).toBeDefined(); // still in memory
  });

  it(`prunes copies older than ${SENT_KEEP_DAYS} days, leaves the login keys`, async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { store, kv } = memoryStore();
      const sent = new SentMessages(store);
      vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
      await sent.remember(CH, { key: { id: "OLD" }, message: { conversation: "old" } });
      await store.write(CH, { "pre-key-1": "k" });
      vi.setSystemTime(new Date("2026-12-07T10:00:00Z"));
      await sent.remember(CH, { key: { id: "NEW" }, message: { conversation: "new" } });
      vi.setSystemTime(new Date("2026-12-08T10:00:01Z"));
      expect(await sent.prune()).toBe(1);
      expect([...kv.keys()].sort()).toEqual([`${CH}:pre-key-1`, `${CH}:sent-msg-NEW`]);
      // A fresh worker (empty memory) can't answer for the pruned one.
      const fresh = new SentMessages(store);
      expect(await fresh.get(CH, { id: "OLD" })).toBeUndefined();
      expect((await fresh.get(CH, { id: "NEW" }))?.conversation).toBe("new");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps at most the newest copies in memory", async () => {
    const { store } = memoryStore();
    const sent = new SentMessages(store, () => {}, () => {}, 2);
    for (const id of ["A", "B", "C"]) await sent.remember(CH, { key: { id }, message: { conversation: id } });
    store.read = async () => ({}); // only memory now
    expect(await sent.get(CH, { id: "A" })).toBeUndefined();
    expect((await sent.get(CH, { id: "C" }))?.conversation).toBe("C");
  });
});

describe("worker HTTP API: incoming files", () => {
  it("returns the file for a sealed reference; too big is 413; unreadable or expired is 410", async () => {
    const { store } = memoryStore();
    const m = new SessionManager(store, () => fakeSocket() as unknown as SocketLike, () => {});
    const seen: unknown[][] = [];
    const download: MediaDownloader = async (msg, kind, max) => {
      seen.push([msg.directPath, kind, max]);
      if (msg.directPath === "/expired") throw Object.assign(new Error("gone"), { output: { statusCode: 410 } });
      return msg.directPath === "/big" ? "tooBig" : Buffer.from("OggS-voice");
    };
    const secret = "s".repeat(32);
    const server = workerServer(m, store, secret, download).listen(0);
    const port = (server.address() as { port: number }).port;
    const ref = (directPath: string) => mediaRef({ message: { audioMessage: { mimetype: "audio/ogg; codecs=opus", mediaKey: Buffer.from("k"), directPath } } })!.raw;
    const call = (body: unknown) => fetch(`http://127.0.0.1:${port}/sessions/${CH}/media`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    try {
      const ok = await call({ kind: "audio", raw: ref("/v/ok"), maxBytes: 10 * 1024 * 1024 });
      expect([ok.status, Buffer.from(await ok.arrayBuffer()).toString()]).toEqual([200, "OggS-voice"]);
      expect(seen[0]).toEqual(["/v/ok", "audio", 10 * 1024 * 1024]);
      expect((await call({ kind: "audio", raw: ref("/big"), maxBytes: 100 })).status).toBe(413);
      expect((await call({ kind: "audio", raw: ref("/expired"), maxBytes: 100 })).status).toBe(410);
      expect((await call({ kind: "audio", raw: "garbage", maxBytes: 100 })).status).toBe(410);
      expect((await call({ kind: "exe", raw: ref("/v/ok") })).status).toBe(422);
      expect((await fetch(`http://127.0.0.1:${port}/sessions/${CH}/media`, { method: "POST", body: "{}" })).status).toBe(401);
    } finally {
      server.close();
    }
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
      expect((await call("POST", `/sessions/${CH}/send-files`, { to: "+919811122233", text: "x", files: [] })).status).toBe(422);
      const bad = await call("POST", `/sessions/${CH}/send-files`, { to: "+919811122233", text: "x", files: [{ url: "http://localhost/x", filename: "x.pdf", contentType: "application/pdf" }] });
      expect([bad.status, await bad.json()]).toEqual([409, { error: "Couldn't read the file x.pdf." }]);
      expect(await (await call("POST", `/sessions/${CH}/logout`, {})).json()).toEqual({ ok: true });
      expect(await (await call("GET", `/sessions/${CH}`)).json()).toMatchObject({ status: "disconnected" });
    } finally {
      server.close();
    }
  });
});

describe("WhatsApp groups", () => {
  it("lists the number's groups, sends to a group one at a time with a pause, and caps the queue", async () => {
    const { store } = memoryStore();
    const gaps: boolean[] = [];
    let sock!: ReturnType<typeof fakeSocket> & { groupFetchAllParticipating: () => Promise<unknown> };
    const m = new SessionManager(
      store,
      () => {
        const s = fakeSocket() as typeof sock;
        s.user = { id: "919000000003@s.whatsapp.net" };
        s.groupFetchAllParticipating = async () => ({
          "120363000000000002@g.us": { id: "120363000000000002@g.us", subject: "Zumba batch", participants: [{}, {}, {}] },
          "919000000003-1600000000@g.us": { id: "919000000003-1600000000@g.us", subject: "Alumni", size: 42 },
          "status@broadcast": { id: "status@broadcast", subject: "x" },
        });
        sock = s;
        setTimeout(() => s.emit("connection.update", { connection: "open" }), 5);
        return s as unknown as SocketLike;
      },
      () => {},
      () => 1,
      (media) => (gaps.push(media), 40),
    );
    await expect(m.groups(CH)).rejects.toThrow("isn't linked");
    await m.start(CH);
    expect(await m.groups(CH)).toEqual([
      { jid: "919000000003-1600000000@g.us", name: "Alumni", size: 42 },
      { jid: "120363000000000002@g.us", name: "Zumba batch", size: 3 },
    ]);

    // Phones go to users; group ids as they are; anything else is refused.
    expect(recipientJid("+91 98111 22233")).toBe("919811122233@s.whatsapp.net");
    expect(recipientJid("120363000000000002@g.us")).toBe("120363000000000002@g.us");
    expect(() => recipientJid("abc@g.us")).toThrow("country code");

    const started = Date.now();
    const times: number[] = [];
    sock.sendMessage.mockImplementation(async (jid: string) => (times.push(Date.now() - started), { key: { id: `MSG-${times.length}`, remoteJid: jid, fromMe: true } }));
    const ids = await Promise.all([m.send(CH, "120363000000000002@g.us", "Class at 6"), m.send(CH, "120363000000000002@g.us", "Bring water")]);
    expect(ids).toEqual(["MSG-1", "MSG-2"]);
    expect(sock.sendMessage.mock.calls.map((c) => c[0])).toEqual(["120363000000000002@g.us", "120363000000000002@g.us"]);
    // The second waited for the pause after the first.
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(35);
    expect(gaps.every((g) => g === false)).toBe(true);
    // A direct message to a person isn't held up.
    expect(await m.send(CH, "+919811122233", "Hi")).toBe("MSG-3");

    // Too many group messages waiting at once: the rest are refused straight away.
    const burst = Array.from({ length: GROUP_QUEUE_MAX + 2 }, (_, i) => m.send(CH, "120363000000000002@g.us", `n${i}`).then(() => "ok", (e: Error) => e.message));
    const out = await Promise.all(burst);
    expect(out.filter((x) => x === "ok")).toHaveLength(GROUP_QUEUE_MAX);
    expect(out.filter((x) => x !== "ok")).toEqual(["Too many group messages at once from this number. Try again in a minute.", "Too many group messages at once from this number. Try again in a minute."]);
  });

  it("GET /sessions/:id/groups", async () => {
    const { store } = memoryStore();
    const m = new SessionManager(store, () => {
      const s = fakeSocket() as ReturnType<typeof fakeSocket> & { groupFetchAllParticipating: () => Promise<unknown> };
      s.user = { id: "919000000004@s.whatsapp.net" };
      s.groupFetchAllParticipating = async () => ({ "120363000000000009@g.us": { id: "120363000000000009@g.us", subject: "Team", size: 5 } });
      setTimeout(() => s.emit("connection.update", { connection: "open" }), 5);
      return s as unknown as SocketLike;
    }, () => {});
    const secret = "g".repeat(32);
    const server = workerServer(m, store, secret).listen(0);
    const port = (server.address() as { port: number }).port;
    const call = (method: string, path: string, auth = secret) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${auth}` } });
    try {
      expect((await call("GET", `/sessions/${CH}/groups`, "wrong")).status).toBe(401);
      expect((await call("GET", `/sessions/${CH}/groups`)).status).toBe(409);
      await m.start(CH);
      expect(await (await call("GET", `/sessions/${CH}/groups`)).json()).toEqual({ groups: [{ jid: "120363000000000009@g.us", name: "Team", size: 5 }] });
    } finally {
      server.close();
    }
  });
});
