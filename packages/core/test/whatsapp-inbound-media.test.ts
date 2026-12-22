import { messages, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectWhatsAppChannel,
  createAgency,
  createSubAccount,
  createWhatsAppQrChannel,
  getConversation,
  handleWhatsAppWebhook,
  inboundFileName,
  listChannels,
  listConversations,
  parseWhatsAppWebhook,
  runInboundMedia,
  setWhatsAppQrCreateContacts,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let waId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

/** Fake Meta Graph API, WhatsApp media host, Storage and the QR worker. */
const uploads: { path: string; type: string; body: string }[] = [];
const graph: Record<string, { status?: number; json: unknown }> = {};
const fileHost: Record<string, Buffer> = {};
let workerReply: () => Response = () => new Response(Buffer.from("OggS-voice"));
const workerCalls: { url: string; body: Record<string, unknown> }[] = [];
const fakeFetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.includes("fields=display_phone_number")) return Response.json({ display_phone_number: "+91 90000 11111" });
  if (url.startsWith("https://graph.facebook.com/")) {
    const id = url.split("/").pop()!;
    const g = graph[id];
    return g ? Response.json(g.json, { status: g.status ?? 200 }) : Response.json({ error: { message: "Unknown media" } }, { status: 404 });
  }
  if (url.startsWith("https://lookaside.test/")) return new Response(fileHost[url] ?? Buffer.alloc(0));
  if (url.startsWith("https://sb.test/storage/v1/object/attachments/")) {
    uploads.push({ path: decodeURIComponent(url.slice("https://sb.test/storage/v1/object/attachments/".length)), type: new Headers(init?.headers).get("content-type")!, body: Buffer.from(init!.body as Uint8Array).toString() });
    return Response.json({ Key: "ok" });
  }
  if (url.startsWith("http://worker.test/")) {
    workerCalls.push({ url, body: JSON.parse(String(init?.body)) });
    return workerReply();
  }
  return Response.json({ error: "unexpected " + url }, { status: 500 });
}) as unknown as typeof fetch;

let n = 0;
async function inbound(message: Record<string, unknown>) {
  const body = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: "919822233344", profile: { name: "Kiran" } }], messages: [{ from: "919822233344", id: `wamid.m${++n}`, ...message }] } }] }] });
  const sig = `sha256=${createHmac("sha256", "app_secret_123456").update(body).digest("hex")}`;
  expect(await run((tx) => handleWhatsAppWebhook(tx, waId, body, sig))).toBe(true);
  return `wamid.m${n}`;
}
const byProvider = async (id: string) => (await t.admin.select().from(messages).where(eq(messages.providerMessageId, id)))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await as((tx) => connectWhatsAppChannel(tx, scope(), { phoneNumberId: "1234567890", accessToken: "EAAG".padEnd(40, "x"), appSecret: "app_secret_123456" }, fakeFetch));
  waId = (await as((tx) => listChannels(tx, subAccountId))).find((c) => c.kind === "whatsapp")!.id;
});
afterAll(async () => {
  delete process.env.SUPABASE_SECRET_KEY;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  await t?.cleanup();
});

describe("incoming WhatsApp files", () => {
  it("reads media from the Cloud API webhook (captions of photos, videos and documents)", () => {
    const p = parseWhatsAppWebhook(JSON.stringify({ entry: [{ changes: [{ value: { messages: [
      { from: "1", id: "a", type: "document", document: { id: "M1", mime_type: "application/pdf", filename: "report.pdf", caption: "my report" } },
      { from: "1", id: "b", type: "audio", audio: { id: "M2", mime_type: "audio/ogg; codecs=opus" } },
      { from: "1", id: "c", type: "text", text: { body: "hi" } },
    ] } }] }] }));
    expect(p.messages).toEqual([
      { from: "1", name: null, id: "a", body: "[Document] my report", media: { kind: "document", mediaId: "M1", mimeType: "application/pdf", filename: "report.pdf" } },
      { from: "1", name: null, id: "b", body: "[Voice note]", media: { kind: "audio", mediaId: "M2", mimeType: "audio/ogg; codecs=opus", filename: null } },
      { from: "1", name: null, id: "c", body: "hi" },
    ]);
    expect(inboundFileName({ kind: "audio", filename: null }, "audio/ogg", new Date("2026-12-04T10:05:00Z"))).toBe("voice-note-20261204-1005.ogg");
  });

  it("Cloud API: the tick downloads the file with the channel's token and saves it onto the message", async () => {
    const photo = await inbound({ type: "image", image: { id: "MEDIA1", mime_type: "image/jpeg", caption: "my report" } });
    expect(await byProvider(photo)).toMatchObject({ body: "[Photo] my report", attachments: [], pendingMedia: { kind: "image", mediaId: "MEDIA1", mimeType: "image/jpeg", tries: 0 } });

    // Without the server key nothing is claimed; the file waits.
    expect(await runInboundMedia(run, { fetch: fakeFetch })).toEqual({ claimed: 0, saved: 0, skipped: 0, failed: 0 });
    Object.assign(process.env, { SUPABASE_SECRET_KEY: "sb_secret_test", NEXT_PUBLIC_SUPABASE_URL: "https://sb.test" });

    graph.MEDIA1 = { json: { url: "https://lookaside.test/m1", mime_type: "image/jpeg", file_size: 9 } };
    fileHost["https://lookaside.test/m1"] = Buffer.from("JPEGBYTES");
    expect(await runInboundMedia(run, { fetch: fakeFetch })).toMatchObject({ claimed: 1, saved: 1 });
    const saved = await byProvider(photo);
    expect(saved.pendingMedia).toBeNull();
    expect(saved.attachments).toEqual([{ path: expect.stringMatching(new RegExp(`^${subAccountId}/[0-9a-f-]{36}/photo-\\d{8}-\\d{4}\\.jpg$`)), name: expect.stringMatching(/^photo-.*\.jpg$/), size: 9, type: "image/jpeg" }]);
    expect(uploads.at(-1)).toMatchObject({ path: saved.attachments[0]!.path, type: "image/jpeg", body: "JPEGBYTES" });
    // The team sees it on the thread.
    const [conv] = await as((tx) => listConversations(tx, subAccountId, { q: "kiran" }));
    expect((await as((tx) => getConversation(tx, subAccountId, conv!.id)))!.messages.at(-1)).toMatchObject({ body: "[Photo] my report", attachments: saved.attachments });
  });

  it("too big, a type that isn't saved, and repeated failures leave the label with a note", async () => {
    const big = await inbound({ type: "video", video: { id: "BIG", mime_type: "video/mp4" } });
    graph.BIG = { json: { url: "https://lookaside.test/big", mime_type: "video/mp4", file_size: 50 * 1024 * 1024 } };
    const exe = await inbound({ type: "document", document: { id: "EXE", mime_type: "application/x-msdownload", filename: "setup.exe" } });
    graph.EXE = { json: { url: "https://lookaside.test/exe", mime_type: "application/x-msdownload", file_size: 2 } };
    fileHost["https://lookaside.test/exe"] = Buffer.from("MZ");
    const broken = await inbound({ type: "image", image: { id: "BROKEN", mime_type: "image/jpeg" } });
    graph.BROKEN = { status: 500, json: { error: { message: "Temporary" } } };
    const before = uploads.length;
    expect(await runInboundMedia(run, { fetch: fakeFetch })).toMatchObject({ claimed: 3, saved: 0, skipped: 2, failed: 1 });
    expect(uploads.length).toBe(before);
    expect(await byProvider(big)).toMatchObject({ body: "[Video] (file over 10.0 MB: not saved, open it on the phone)", pendingMedia: null, attachments: [] });
    expect(await byProvider(exe)).toMatchObject({ body: "[Document] (setup.exe: this type of file isn't saved, open it on the phone)", pendingMedia: null });
    // The failed one waits before trying again, then gives up after 4 tries.
    expect((await byProvider(broken)).pendingMedia).toMatchObject({ tries: 1 });
    expect(await runInboundMedia(run, { fetch: fakeFetch })).toMatchObject({ claimed: 0 });
    await t.admin.execute(sql`update public.messages set pending_media = pending_media || '{"tries": 4, "nextAt": null}'::jsonb where provider_message_id = ${broken}`);
    await runInboundMedia(run, { fetch: fakeFetch });
    expect(await byProvider(broken)).toMatchObject({ body: "[Photo] (the file couldn't be saved)", pendingMedia: null });
  });

  it("WhatsApp (QR): the worker opens its sealed reference and returns the file; an old worker leaves a note", async () => {
    const qrId = await as((tx) => createWhatsAppQrChannel(tx, scope()));
    Object.assign(process.env, { WHATSAPP_WORKER_URL: "http://worker.test", WHATSAPP_WORKER_SECRET: "s".repeat(32) });
    try {
      await as((tx) => setWhatsAppQrCreateContacts(tx, qrId!, true)); // the sender isn't a contact yet
      const record = async (id: string) => {
        await run((tx) => tx.execute(sql`select app.record_inbound_message(${qrId}::uuid, '+919822233344', 'Kiran', '[Voice message]', ${id})`));
        await run((tx) => tx.execute(sql`select app.set_inbound_media(${qrId}::uuid, ${id}, ${JSON.stringify({ kind: "audio", mimeType: "audio/ogg; codecs=opus", filename: null, raw: "SEALED-" + id })}::jsonb)`));
      };
      await record("3EB0VOICE");
      expect(await runInboundMedia(run, { fetch: fakeFetch })).toMatchObject({ claimed: 1, saved: 1 });
      expect(workerCalls.at(-1)).toEqual({ url: `http://worker.test/sessions/${qrId}/media`, body: { kind: "audio", raw: "SEALED-3EB0VOICE", maxBytes: 10 * 1024 * 1024 } });
      expect((await byProvider("3EB0VOICE")).attachments).toEqual([expect.objectContaining({ name: expect.stringMatching(/^voice-note-.*\.ogg$/), type: "audio/ogg", size: 10 })]);

      workerReply = () => Response.json({ error: "Not found" }, { status: 404 });
      await record("3EB0OLD");
      expect(await runInboundMedia(run, { fetch: fakeFetch })).toMatchObject({ claimed: 1, skipped: 1 });
      expect(await byProvider("3EB0OLD")).toMatchObject({ body: "[Voice message] (the file is no longer available from WhatsApp)", pendingMedia: null });

      // Only the account's own channel can mark files, and only on its incoming messages.
      await run((tx) => tx.execute(sql`select app.set_inbound_media(${waId}::uuid, '3EB0OLD', '{"kind":"image","mimeType":"image/jpeg"}'::jsonb)`));
      expect((await byProvider("3EB0OLD")).pendingMedia).toBeNull();
    } finally {
      delete process.env.WHATSAPP_WORKER_URL;
      delete process.env.WHATSAPP_WORKER_SECRET;
    }
  });
});
