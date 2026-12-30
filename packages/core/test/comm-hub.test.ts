import { agencyMembers, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { createDecipheriv, createECDH, createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  CHAT_ACCEPT,
  CHAT_TYPES_TEXT,
  chatFileStore,
  chatFileType,
  chatUploadTarget,
  checkChatFileBytes,
  commClientUnread,
  commDefaultFilter,
  commHubHref,
  commQuoteLabel,
  commRailFilterFor,
  commStageCounts,
  commStageOf,
  commTeamRows,
  createAgency,
  createCommGroup,
  createCommTopic,
  createProject,
  createSubAccount,
  ensureCommClientConversation,
  filterCommClientDms,
  filterCommClients,
  findCommMentions,
  finishChatUploads,
  commHeartbeat,
  getCommConversation,
  getClientHubRail,
  getCommHubRail,
  getCommMessage,
  getCommThread,
  isChatUploadPath,
  listCommMessages,
  listProjects,
  markCommRead,
  listCommMessagesSince,
  moveCommMessage,
  pickCommTopic,
  postCommMessage,
  pushVapidKeys,
  runCommPush,
  sendCommMessagePush,
  setProjectStatus,
  UserFacingError,
  type ChatFileStore,
  type CommClientProject,
  type CommRail,
} from "../src";

// A 1×1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** A ZIP of empty files with these names. */
function zipOf(names: string[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;
  for (const n of names) {
    const name = Buffer.from(n);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(at, 42);
    local.push(l, name);
    central.push(c, name);
    at += 30 + name.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, dir, end]);
}
const MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(413)]);
const PLAIN = [
  { name: "leads.csv", mime: "text/csv", data: Buffer.from("name,phone\nAsha,98765\n") },
  { name: "notes.txt", mime: "text/plain", data: Buffer.from("Call Asha on Friday") },
  { name: "assets.zip", mime: "application/zip", data: zipOf(["logo.png", "copy/page.html"]) },
  { name: "jingle.mp3", mime: "audio/mpeg", data: MP3 },
];

const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();
/** A browser's push keys, and a way to read what was sent to it (RFC 8291). */
function device(endpoint: string) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = Buffer.alloc(16, 7);
  return {
    endpoint,
    p256dh: ecdh.getPublicKey().toString("base64url"),
    auth: auth.toString("base64url"),
    decrypt(body: Buffer) {
      const salt = body.subarray(0, 16);
      const idLen = body[20]!;
      const asPublic = body.subarray(21, 21 + idLen);
      const ikm = hmac(hmac(auth, ecdh.computeSecret(asPublic)), Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), asPublic, Buffer.from([1])]));
      const prk = hmac(salt, ikm);
      const cek = hmac(prk, Buffer.from("Content-Encoding: aes128gcm\0\x01")).subarray(0, 16);
      const nonce = hmac(prk, Buffer.from("Content-Encoding: nonce\0\x01")).subarray(0, 12);
      const data = body.subarray(21 + idLen);
      const d = createDecipheriv("aes-128-gcm", cek, nonce);
      d.setAuthTag(data.subarray(data.length - 16));
      const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
      return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString()) as Record<string, unknown>;
    },
  };
}

describe("chat files (no database)", () => {
  it("says what a file will be, or why it can't be sent", () => {
    expect(chatFileType({ name: "a.png", type: "image/png", size: 10 })).toMatchObject({ mime: "image/png", ext: "png", kind: "image" });
    expect(chatFileType({ name: "deck.pptx", type: "", size: 10 })).toMatchObject({ ext: "pptx", kind: "doc" });
    expect(chatFileType({ name: "big.png", type: "image/png", size: 16 * 1024 * 1024 })).toEqual({ problem: "Images can be up to 15 MB." });
    expect(chatFileType({ name: "x.exe", type: "application/x-msdownload", size: 10 })).toHaveProperty("problem");
    expect(chatFileType({ name: "empty.pdf", type: "application/pdf", size: 0 })).toHaveProperty("problem");
  });

  it("puts a client chat's images in media and documents in the Library; internal files under the agency", () => {
    const client = { id: "c1", kind: "client" as const, agencyId: "a1", subAccountId: "11111111-1111-1111-1111-111111111111" };
    const img = chatUploadTarget(client, { ext: "png", kind: "image" }, "22222222-2222-2222-2222-222222222222");
    expect(img).toEqual({ bucket: "media", path: "11111111-1111-1111-1111-111111111111/chat/22222222-2222-2222-2222-222222222222.png" });
    expect(chatUploadTarget(client, { ext: "pdf", kind: "doc" }).bucket).toBe("library");
    expect(isChatUploadPath(client, img.bucket, img.path)).toBe(true);
    expect(isChatUploadPath(client, "media", "99999999-1111-1111-1111-111111111111/chat/22222222-2222-2222-2222-222222222222.png")).toBe(false);
    const internal = { id: "33333333-3333-3333-3333-333333333333", kind: "internal_team" as const, agencyId: "44444444-4444-4444-4444-444444444444", subAccountId: null };
    const doc = chatUploadTarget(internal, { ext: "png", kind: "image" });
    expect(doc.bucket).toBe("library");
    expect(doc.path.startsWith("44444444-4444-4444-4444-444444444444/comm/33333333-3333-3333-3333-333333333333/")).toBe(true);
    expect(isChatUploadPath(internal, "media", doc.path)).toBe(false);
  });

  it("checks a file by its bytes", async () => {
    expect(await checkChatFileBytes(PNG, "dot.png", { mime: "image/png", bucket: "media" })).toEqual({ mime: "image/png", width: 1, height: 1 });
    await expect(checkChatFileBytes(PNG, "dot.jpg", { mime: "image/jpeg", bucket: "media" })).rejects.toThrow(UserFacingError);
    await expect(checkChatFileBytes(Buffer.from("not a pdf at all"), "x.pdf", { mime: "application/pdf", bucket: "library" })).rejects.toThrow(UserFacingError);
  });

  it("takes CSV, TXT, ZIP and MP3 by their name, whatever type the browser gives", () => {
    const type = (name: string, type: string, size = 10) => chatFileType({ name, type, size });
    for (const given of ["text/csv", "application/vnd.ms-excel", "text/plain", "application/octet-stream", ""]) expect(type("Leads.CSV", given)).toEqual({ mime: "text/csv", ext: "csv", kind: "doc" });
    for (const given of ["application/zip", "application/x-zip-compressed", ""]) expect(type("assets.zip", given)).toEqual({ mime: "application/zip", ext: "zip", kind: "doc" });
    for (const given of ["audio/mpeg", "audio/mp3", ""]) expect(type("jingle.mp3", given)).toEqual({ mime: "audio/mpeg", ext: "mp3", kind: "doc" });
    expect(type("notes.txt", "text/plain")).toEqual({ mime: "text/plain", ext: "txt", kind: "doc" });
    // Without an extension the type decides; with another one it doesn't.
    expect(type("README", "text/plain")).toMatchObject({ ext: "txt" });
    for (const [name, given] of [["page.html", "text/plain"], ["run.bat", "text/plain"], ["app.jar", "application/zip"], ["book.xlsm", "application/zip"], ["old.xls", "application/vnd.ms-excel"], ["a.wav", "audio/wav"]] as const) {
      expect(type(name, given), name).toEqual({ problem: `You can send ${CHAT_TYPES_TEXT}.` });
    }
    // An Office file some browsers call a ZIP is still one.
    expect(type("plan.docx", "application/zip")).toMatchObject({ ext: "docx" });
    for (const f of PLAIN) {
      expect(type(f.name, f.mime, 25 * 1024 * 1024)).toHaveProperty("mime", f.mime);
      expect(type(f.name, f.mime, 25 * 1024 * 1024 + 1)).toEqual({ problem: "Files can be up to 25 MB." });
      expect(CHAT_ACCEPT.split(",")).toContain(`.${f.name.split(".")[1]}`);
    }
  });

  it("checks CSV, TXT, ZIP and MP3 files by their bytes", async () => {
    const check = (data: Buffer, name: string, mime: string) => checkChatFileBytes(data, name, { mime, bucket: "library" });
    for (const f of PLAIN) expect(await check(f.data, f.name, f.mime), f.name).toEqual({ mime: f.mime, width: null, height: null });
    // Other encodings: Excel's UTF-16 and Windows-1252.
    await expect(check(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("a,b", "utf16le")]), "u.csv", "text/csv")).resolves.toBeTruthy();
    await expect(check(Buffer.from([0x63, 0x61, 0x66, 0xe9]), "cafe.txt", "text/plain")).resolves.toBeTruthy();
    await expect(check(Buffer.concat([Buffer.from("ID3"), Buffer.alloc(20)]), "tagged.mp3", "audio/mpeg")).resolves.toBeTruthy();
    await expect(check(zipOf([]), "empty.zip", "application/zip")).resolves.toBeTruthy();
    // Something else under one of these names.
    const exe = Buffer.alloc(256);
    exe.write("MZ", 0, "latin1");
    exe.writeUInt32LE(128, 60);
    exe.write("PE", 128, "latin1");
    for (const f of PLAIN) await expect(check(exe, f.name, f.mime), f.name).rejects.toThrow(/Programs and installers/);
    await expect(check(PNG, "x.txt", "text/plain")).rejects.toThrow(UserFacingError);
    await expect(check(Buffer.from("%PDF-1.7 hello"), "x.csv", "text/csv")).rejects.toThrow(UserFacingError);
    await expect(check(Buffer.from("a\0b"), "x.txt", "text/plain")).rejects.toThrow(UserFacingError);
    await expect(check(Buffer.from("just text"), "x.mp3", "audio/mpeg")).rejects.toThrow(UserFacingError);
    await expect(check(Buffer.from("just text"), "x.zip", "application/zip")).rejects.toThrow(/readable ZIP/);
    // A script is text too: refused by its name, also when that hides behind characters taken out of it.
    for (const name of ["run.bat", "page.html", "notes.txt.vbs"]) await expect(check(Buffer.from("echo hi"), name, "text/plain"), name).rejects.toThrow(UserFacingError);
    const chat = { id: "c1", kind: "client" as const, agencyId: "a1", subAccountId: "11111111-1111-1111-1111-111111111111" };
    const { bucket, path } = chatUploadTarget(chat, { ext: "txt", kind: "doc" });
    const store = { read: async () => Buffer.from("echo hi"), remove: async () => undefined } as unknown as ChatFileStore;
    await expect(finishChatUploads(store, chat, [{ bucket, path, storage: "supabase", name: "run.b\\at", mime: "text/plain" }])).rejects.toThrow(UserFacingError);
    // Macros: an Office file renamed, or one inside.
    await expect(check(zipOf(["[Content_Types].xml", "xl/workbook.xml", "xl/vbaProject.bin"]), "x.zip", "application/zip")).rejects.toThrow(/macros/);
    await expect(check(zipOf(["reports/June.xlsm"]), "x.zip", "application/zip")).rejects.toThrow(/macros/);
  });

  it("stores CSV, TXT and ZIP as plain bytes, and MP3 as audio", async () => {
    const f = (async () => Response.json({ url: "/object/upload/sign/x?token=t" })) as unknown as typeof fetch;
    const store = chatFileStore({ NEXT_PUBLIC_SUPABASE_URL: "https://s.test", SUPABASE_SECRET_KEY: "k" }, f);
    const r2 = chatFileStore({ R2_ACCOUNT_ID: "a".repeat(32), R2_ACCESS_KEY_ID: "b", R2_SECRET_ACCESS_KEY: "c", R2_PUBLIC_BUCKET: "pub", R2_PRIVATE_BUCKET: "priv", NEXT_PUBLIC_R2_PUBLIC_URL: "https://files.test" }, f);
    expect(r2.storage).toBe("r2");
    for (const s of [store, r2]) {
      for (const p of PLAIN) expect((await s.startUpload("library", "a/chat/b.bin", p.mime)).headers["content-type"], p.name).toBe(p.mime === "audio/mpeg" ? "audio/mpeg" : "application/octet-stream");
      expect((await s.startUpload("library", "a/chat/b.pdf", "application/pdf")).headers["content-type"]).toBe("application/pdf");
    }
  });

  it("quotes an MP3 by its name and a recording as a voice note", () => {
    const quote = (name: string, mime: string) => commQuoteLabel({ id: "m", topicId: "t", authorId: null, authorName: "Asha", body: "", format: null, deleted: false, file: { name, mime }, files: 1 });
    expect(quote("jingle.mp3", "audio/mpeg")).toBe("jingle.mp3");
    expect(quote("Voice note 1.webm", "audio/webm")).toBe("Voice note");
  });

  it("finds @mentions by full name, longest first", () => {
    const people = [{ id: "a", name: "Priya" }, { id: "b", name: "Priya Shah" }, { id: "c", name: "Ravi" }];
    expect(findCommMentions("Hi @Priya Shah, can you check?", people)).toEqual(["b"]);
    expect(findCommMentions("@priya and @Ravi", people).sort()).toEqual(["a", "c"]);
    expect(findCommMentions("email me at ravi@example.com", people)).toEqual([]);
  });

  it("orders the TEAM rows and filters clients", () => {
    const s = (at: string | null, unread = 0) => ({ last: null, unread, last_message_at: at, conversation_id: at ? `conv-${at}` : null });
    const rail: CommRail = {
      me: "me", agency_wide: true, can_manage_groups: false, team: { ...s("2026-01-01"), members: 3 },
      groups: [{ ...s("2026-01-03"), name: "Design", members: 2 }],
      teammates: [{ ...s(null), user_id: "u1", name: "Asha", online: false }, { ...s("2026-01-05", 2), user_id: "u2", name: "Zed", online: true }],
      clients: [{ ...s("2026-01-02", 1), sub_account_id: "s1", name: "Acme", mine: true }, { ...s(null), sub_account_id: "s2", name: "Bravo", mine: false }],
      client_dms: [],
    };
    expect(commTeamRows(rail).map((r) => r.key)).toEqual(["internal", "dm:u2", "group:conv-2026-01-03", "dm:u1"]);
    expect(filterCommClients(rail.clients, "mine").map((c) => c.name)).toEqual(["Acme"]);
    expect(filterCommClients(rail.clients, "unread").map((c) => c.name)).toEqual(["Acme"]);
    expect(filterCommClients(rail.clients, "all", "bra").map((c) => c.name)).toEqual(["Bravo"]);
    // Stage chips and warning counts (docs/COMM-HUB.md "Projects in the Client Hub").
    const project = (status: string, extra: Partial<CommClientProject> = {}): CommClientProject => ({
      id: `p-${status}`, name: "Funnel", status, statusLabel: status, stage: commStageOf(status), overdue: false, onboarding: false, pendingApproval: false, count: 1, ...extra,
    });
    const projects = { s1: project("in_progress", { overdue: true }), s2: project("on_hold", { overdue: true }) };
    expect(commStageCounts(rail.clients, projects)).toEqual({
      stages: { active: 1, launched: 0, paused: 1, closed: 0 },
      // A paused project's overdue phase doesn't count (like the old Projects page: Active and Launched only).
      warnings: { onboarding: 0, pending_approval: 0, overdue: 1 },
    });
    expect(filterCommClients(rail.clients, "paused", "", projects).map((c) => c.name)).toEqual(["Bravo"]);
    expect(filterCommClients(rail.clients, "overdue", "", projects).map((c) => c.name)).toEqual(["Acme"]);
    expect(filterCommClients(rail.clients, "launched", "", projects)).toEqual([]);
    // The owner's Archived filter lists the clients it's given, by name; they aren't in the other lists or the counts.
    const archived = [{ ...s(null), sub_account_id: "s3", name: "Arali", mine: false }, { ...s(null), sub_account_id: "s4", name: "Zen", mine: false }];
    expect(filterCommClients(archived, "archived", "", { s3: project("archived") }).map((c) => c.name)).toEqual(["Arali", "Zen"]);
    expect(filterCommClients(archived, "archived", "ara").map((c) => c.name)).toEqual(["Arali"]);
    expect(commStageCounts(archived, { s3: project("archived", { overdue: true }) })).toEqual({
      stages: { active: 0, launched: 0, paused: 0, closed: 0 }, warnings: { onboarding: 0, pending_approval: 0, overdue: 0 },
    });
    // Someone assigned to some clients only: no Internal Team row.
    expect(commTeamRows({ ...rail, agency_wide: false, team: null, groups: [], teammates: [] })).toEqual([]);
    expect(commHubHref("ag", { kind: "client", id: "c", subAccountId: "s1" }, { topic: "t1", thread: "m1" })).toBe("/agency/ag/chat?c=s1&topic=t1&thread=m1");
    expect(commHubHref("ag", { kind: "dm", id: "c", otherUserId: "u1" })).toBe("/agency/ag/chat?team=dm%3Au1");
    expect(commHubHref("ag", { kind: "client_dm", id: "c", subAccountId: "s1", otherUserId: "u9" })).toBe("/agency/ag/chat?c=s1&dm=u9");
  });
});

describe("the Client Hub's client filter (no database)", () => {
  const s = (unread = 0) => ({ last: null, unread, last_message_at: null, conversation_id: null });
  const client = (id: string, unread = 0) => ({ ...s(unread), sub_account_id: id, name: id, mine: false });
  const dm = (id: string, unread = 0) => ({ ...s(unread), sub_account_id: id, client_name: id, user_id: `u-${id}`, name: "Asha", online: false });
  const project = (status: string): CommClientProject => ({ id: status, name: "Funnel", status, statusLabel: status, stage: commStageOf(status), overdue: false, onboarding: false, pendingApproval: false, count: 1 });
  const rail = {
    clients: [client("live"), client("out"), client("hold"), client("done", 1), client("bare")],
    archived_clients: [client("old")],
    client_dms: [dm("live"), dm("done", 2), dm("bare")],
    projects: { live: project("in_progress"), out: project("launched"), hold: project("on_hold"), done: project("closed"), old: project("archived") },
  };

  it("opens on Active, or on All when no client has a stage", () => {
    expect(commDefaultFilter(rail)).toBe("active");
    expect(filterCommClients(rail.clients, commDefaultFilter(rail), "", rail.projects).map((c) => c.name)).toEqual(["live"]);
    // Every client closed: still Active, so closed clients never fill the default list.
    expect(commDefaultFilter({ clients: [client("done")], projects: rail.projects })).toBe("active");
    expect(commDefaultFilter({ clients: rail.clients, projects: {} })).toBe("all");
    expect(commDefaultFilter({ clients: [], projects: {} })).toBe("active");
  });

  it("client messages follow the filter", () => {
    const of = (f: Parameters<typeof filterCommClientDms>[1]) => filterCommClientDms(rail, f).map((d) => d.sub_account_id);
    expect(of("active")).toEqual(["live"]);
    expect(of("closed")).toEqual(["done"]);
    expect(of("launched")).toEqual([]);
    expect(of("unread")).toEqual(["done"]);
    expect(of("all")).toEqual(["live", "done", "bare"]);
    expect(of("archived")).toEqual([]);
  });

  it("opening a client moves to a filter that lists it, and only when needed", () => {
    expect(commRailFilterFor(rail, null, "active")).toBe("active");
    expect(commRailFilterFor(rail, "live", "active")).toBe("active");
    expect(commRailFilterFor(rail, "out", "active")).toBe("launched");
    expect(commRailFilterFor(rail, "hold", "active")).toBe("paused");
    expect(commRailFilterFor(rail, "done", "active")).toBe("closed");
    expect(commRailFilterFor(rail, "bare", "active")).toBe("all"); // no project: no stage
    expect(commRailFilterFor(rail, "old", "active")).toBe("archived");
    expect(commRailFilterFor(rail, "live", "archived")).toBe("active");
    expect(commRailFilterFor(rail, "done", "all")).toBe("all");
    expect(commRailFilterFor(rail, "done", "unread")).toBe("unread");
    expect(commRailFilterFor(rail, "unknown", "active")).toBe("active");
  });
});

describe("the hub as people use it", () => {
  let t: TestDb;
  let owner: string;
  let staff: string;
  let client: string;
  let agencyId: string;
  let subAccountId: string;
  let conv: string;
  const as = <T>(u: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: u }, fn);

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("hub-owner@example.com");
    staff = await t.createUser("priya@example.com");
    client = await t.createUser("client@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-hub" }));
    subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Dr Mehta" }));
    await t.admin.insert(agencyMembers).values({ agencyId, userId: staff, role: "staff" });
    await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: client, role: "user", modules: ["contacts"] });
    conv = await as(client, (tx) => ensureCommClientConversation(tx, subAccountId));
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it("a client and the team talk in # General; the client's unread badge clears on read", async () => {
    const view = (await as(client, (tx) => getCommConversation(tx, conv)))!;
    expect(view).toMatchObject({ kind: "client", name: "Dr Mehta", canManageTopics: false, isOperator: false, canPost: true });
    const general = pickCommTopic(view)!;
    expect(general.name).toBe("General");
    await as(staff, (tx) => postCommMessage(tx, { topicId: general.id, body: "Welcome aboard!" }));
    expect(await as(client, (tx) => commClientUnread(tx, subAccountId))).toEqual({ agency: 1, team: 0 });
    await as(client, (tx) => markCommRead(tx, general.id));
    expect(await as(client, (tx) => commClientUnread(tx, subAccountId))).toEqual({ agency: 0, team: 0 });
    const rail = await as(owner, (tx) => getCommHubRail(tx, agencyId));
    expect(rail.clients[0]).toMatchObject({ sub_account_id: subAccountId, last: { body: "Welcome aboard!", author: "priya" } });
  });

  it("the rail carries each client's current project: its stage and how many projects it has", async () => {
    const empty = await as(owner, (tx) => getClientHubRail(tx, agencyId));
    expect(empty.projects?.[subAccountId]).toBeUndefined();
    const details = { operatorId: null, driveFolderUrl: "", assetsFolderUrl: "", startVideoUrl: "", worksheetUrl: "", funnelType: null };
    await as(owner, (tx) => createProject(tx, { agencyId, subAccountId, userId: owner }, { ...details, name: "Old funnel", status: "closed" }));
    const current = await as(owner, (tx) => createProject(tx, { agencyId, subAccountId, userId: owner }, { ...details, name: "Webinar funnel", status: "in_progress" }));
    const rail = await as(owner, (tx) => getClientHubRail(tx, agencyId));
    expect(rail.agency_wide).toBe(true);
    // The furthest from finished wins (Active over Closed), with how many listed projects the client has.
    expect(rail.projects?.[subAccountId]).toMatchObject({ id: current, name: "Webinar funnel", status: "in_progress", statusLabel: "In progress", stage: "active", count: 2 });
    expect(commStageCounts(rail.clients, rail.projects).stages).toMatchObject({ active: 1, closed: 0 });
  });

  it("an archived client is only in the agency owner's archived list, and comes back when a project is unarchived", async () => {
    const all = await as(owner, (tx) => listProjects(tx, { subAccountId }));
    const [closed, live] = [all.find((p) => p.status === "closed")!, all.find((p) => p.status === "in_progress")!];
    const move = (u: string, id: string, status: string) => as(u, (tx) => setProjectStatus(tx, subAccountId, id, status));
    const names = async (u: string) => {
      const r = await as(u, (tx) => getClientHubRail(tx, agencyId));
      return { can: r.can_archive, clients: r.clients.map((c) => c.name), archived: r.archived_clients?.map((c) => c.name), project: r.projects?.[subAccountId] };
    };
    // One live project left: the client stays, counting only that one.
    await move(owner, closed.id, "archived");
    expect(await names(staff)).toMatchObject({ can: false, clients: ["Dr Mehta"], archived: [], project: { id: live.id, count: 1 } });
    // All archived: gone for staff (list, projects, chat), under Archived for the owner.
    await move(owner, live.id, "archived");
    expect(await names(staff)).toEqual({ can: false, clients: [], archived: [], project: undefined });
    expect(await as(staff, (tx) => getCommConversation(tx, conv))).toBeNull();
    expect(await names(owner)).toMatchObject({ can: true, clients: [], archived: ["Dr Mehta"], project: { status: "archived", statusLabel: "Archived", stage: null, count: 2 } });
    // Unarchived: back for everyone.
    await move(owner, live.id, "in_progress");
    expect(await names(staff)).toMatchObject({ clients: ["Dr Mehta"], project: { id: live.id, stage: "active" } });
    expect(await names(owner)).toMatchObject({ clients: ["Dr Mehta"], archived: [] });
    await move(owner, closed.id, "closed");
  });

  it("reads one message back as the person (the chat swaps its \"Sending…\" copy for it)", async () => {
    const general = pickCommTopic((await as(client, (tx) => getCommConversation(tx, conv)))!)!.id;
    const id = await as(client, (tx) => postCommMessage(tx, { topicId: general, body: "Can we talk Friday?" }));
    const saved = await as(client, (tx) => getCommMessage(tx, id, { isOperator: false }));
    expect(saved).toMatchObject({ id, topicId: general, parentId: null, kind: "user", body: "Can we talk Friday?", authorId: client, deleted: false, files: [] });
    expect(saved?.pending).toBeUndefined();
    expect((await as(staff, (tx) => getCommMessage(tx, id, { isOperator: true })))?.body).toBe("Can we talk Friday?");
    expect(await as(client, (tx) => getCommMessage(tx, "00000000-0000-4000-8000-000000000000", { isOperator: false }))).toBeNull();
  });

  it("refusals come back as plain messages", async () => {
    await expect(as(client, (tx) => createCommTopic(tx, conv, "Ads"))).rejects.toThrow("Only the agency team can add topics here.");
    await expect(as(staff, (tx) => createCommGroup(tx, agencyId, "Design", [staff]))).rejects.toThrow("Only the agency owner can make groups.");
    const view = (await as(staff, (tx) => getCommConversation(tx, conv)))!;
    await expect(as(staff, (tx) => postCommMessage(tx, { topicId: pickCommTopic(view)!.id, body: "   " }))).rejects.toThrow("Write a message.");
  });

  it("moving a thread hides the breadcrumb from the client but shows it to the team", async () => {
    const ads = await as(staff, (tx) => createCommTopic(tx, conv, "Ads"));
    const general = pickCommTopic((await as(staff, (tx) => getCommConversation(tx, conv)))!)!.id;
    const root = await as(client, (tx) => postCommMessage(tx, { topicId: general, body: "What's our ad budget?" }));
    await as(staff, (tx) => postCommMessage(tx, { topicId: general, body: "Checking", parentId: root }));
    const beforeMove = new Date(Date.now() - 1000).toISOString();
    await as(staff, (tx) => moveCommMessage(tx, root, ads));
    // The live feed's refetch of General hands back the moved message with its new topic (so the browser drops it),
    // and #Ads's refetch picks it up.
    const sinceGeneral = await as(client, (tx) => listCommMessagesSince(tx, general, beforeMove, { isOperator: false }));
    expect(sinceGeneral.find((m) => m.id === root)?.topicId).toBe(ads);
    const sinceAds = await as(client, (tx) => listCommMessagesSince(tx, ads, beforeMove, { isOperator: false }));
    expect(sinceAds.some((m) => m.id === root && m.topicId === ads)).toBe(true);
    const forTeam = await as(staff, (tx) => listCommMessages(tx, general, { isOperator: true }));
    const forClient = await as(client, (tx) => listCommMessages(tx, general, { isOperator: false }));
    expect(forTeam.messages.some((m) => m.kind === "system" && m.systemEvent?.type === "moved" && m.systemEvent.to_name === "Ads")).toBe(true);
    expect(forClient.messages.some((m) => m.kind === "system")).toBe(false);
    const inAds = await as(client, (tx) => listCommMessages(tx, ads, { isOperator: false }));
    expect(inAds.messages.map((m) => [m.body, m.replyCount, m.movedFromName])).toEqual([["What's our ad budget?", 1, null]]);
    const thread = (await as(staff, (tx) => getCommThread(tx, root, { isOperator: true })))!;
    expect(thread.replies.map((r) => r.body)).toEqual(["Checking"]);
    expect(thread.root.movedFromName).toBe("General");
  });

  it("uploaded files are checked by their bytes and become Library files", async () => {
    const view = (await as(client, (tx) => getCommConversation(tx, conv)))!;
    const target = chatUploadTarget(view, { ext: "png", kind: "image" });
    const removed: string[] = [];
    const store = {
      read: async (_b: string, _s: string, path: string) => (path === target.path ? PNG : Buffer.from("not a document")),
      remove: async (_b: string, _s: string, path: string) => void removed.push(path),
    } as unknown as ChatFileStore;
    const files = await finishChatUploads(store, view, [{ bucket: target.bucket, storage: "supabase", path: target.path, name: "logo.png", mime: "image/png" }]);
    expect(files[0]).toMatchObject({ mime: "image/png", width: 1, height: 1, size: PNG.length });
    await as(client, (tx) => postCommMessage(tx, { topicId: pickCommTopic(view)!.id, body: "" }, files));
    const [asset] = await t.admin.execute<{ name: string }>(sql`select f.name from media_assets a join media_folders f on f.id = a.folder_id where a.path = ${target.path}`);
    expect(asset?.name).toBe("# General");
    // A file that isn't what it says is refused and removed again.
    const bad = chatUploadTarget(view, { ext: "pdf", kind: "doc" });
    await expect(finishChatUploads(store, view, [{ bucket: bad.bucket, storage: "supabase", path: bad.path, name: "x.pdf", mime: "application/pdf" }])).rejects.toThrow(UserFacingError);
    expect(removed).toEqual([bad.path]);
  });

  it("CSV, TXT, ZIP and MP3 files are posted in a client chat and saved in its Library", async () => {
    const view = (await as(client, (tx) => getCommConversation(tx, conv)))!;
    const sent = PLAIN.map((f) => {
      const type = chatFileType({ name: f.name, type: "", size: f.data.length });
      if ("problem" in type) throw new Error(type.problem);
      return { ...f, ...chatUploadTarget(view, type) };
    });
    expect(sent.every((f) => f.bucket === "library")).toBe(true);
    const store = { read: async (_b: string, _s: string, path: string) => sent.find((f) => f.path === path)!.data, remove: async () => undefined } as unknown as ChatFileStore;
    const files = await finishChatUploads(store, view, sent.map(({ bucket, path, name, mime }) => ({ bucket, path, name, mime, storage: "supabase" as const })));
    const id = await as(client, (tx) => postCommMessage(tx, { topicId: pickCommTopic(view)!.id, body: "" }, files));
    const message = (await as(staff, (tx) => getCommMessage(tx, id, { isOperator: true })))!;
    const want = PLAIN.map((f) => expect.objectContaining({ name: f.name, mime: f.mime }));
    expect(message.files).toHaveLength(4);
    expect(message.files).toEqual(expect.arrayContaining(want));
    const saved = await t.admin.execute(sql`select a.name, a.mime, a.bucket, f.name as folder, p.name as parent from media_assets a
      join media_folders f on f.id = a.folder_id join media_folders p on p.id = f.parent_id
      join comm_attachments c on c.media_asset_id = a.id where c.message_id = ${id}`);
    expect(saved).toHaveLength(4);
    for (const f of PLAIN) expect(saved).toContainEqual({ name: f.name, mime: f.mime, bucket: "library", folder: "# General", parent: "Chat Uploads" });
  });

  it("pushes a new message at once, with high urgency and its topic, to every device (the tick doesn't send it again)", async () => {
    const keys = pushVapidKeys();
    Object.assign(process.env, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:support@example.test" });
    try {
      await t.admin.execute(sql`update comm_push_queue set claimed_at = now()`);
      await t.admin.execute(sql`delete from push_subscriptions where user_id = ${client}`);
      // Two devices: the client's laptop (where the chat may be open) and their phone. Both get it.
      const laptop = device("https://fcm.googleapis.com/fcm/send/laptop");
      const phone = device("https://web.push.apple.com/phone");
      for (const d of [laptop, phone]) {
        await t.admin.execute(sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (${client}, ${d.endpoint}, ${d.p256dh}, ${d.auth})`);
      }
      const general = pickCommTopic((await as(staff, (tx) => getCommConversation(tx, conv)))!)!.id;
      // Being on the topic somewhere (presence is per person, not per device) no longer holds it back.
      await as(client, (tx) => commHeartbeat(tx, agencyId, general));
      const id = await as(staff, (tx) => postCommMessage(tx, { topicId: general, body: "Your invoice is ready" }));
      const sent: { url: string; headers: Headers; body: Buffer }[] = [];
      const fakeFetch = (async (url: string, init: RequestInit) => {
        sent.push({ url: String(url), headers: new Headers(init.headers), body: Buffer.from(init.body as Uint8Array) });
        return new Response(null, { status: 201 });
      }) as unknown as typeof fetch;
      // Straight after the post (no 2-second wait for the tick).
      const out = await sendCommMessagePush((fn) => withService(t.admin, fn), id, { fetch: fakeFetch });
      expect(out).toEqual({ notifications: 1, sent: 2 });
      expect(sent.map((s) => s.url).sort()).toEqual([laptop.endpoint, phone.endpoint].sort());
      for (const s of sent) {
        expect(s.headers.get("urgency")).toBe("high");
        const d = s.url === laptop.endpoint ? laptop : phone;
        expect(d.decrypt(s.body)).toMatchObject({ body: expect.stringContaining("Your invoice is ready"), tag: `comm-${conv}`, topic: general, link: expect.stringContaining(`topic=${general}`) });
      }
      // Sent once: not again by a second call, nor by the tick.
      expect(await sendCommMessagePush((fn) => withService(t.admin, fn), id, { fetch: fakeFetch })).toEqual({ notifications: 0, sent: 0 });
      await t.admin.execute(sql`update comm_push_queue set created_at = now() - interval '5 seconds' where claimed_at is null`);
      expect(await runCommPush((fn) => withService(t.admin, fn), { fetch: fakeFetch })).toEqual({ notifications: 0, sent: 0 });
      expect(sent).toHaveLength(2);
    } finally {
      await t.admin.execute(sql`delete from push_subscriptions where user_id = ${client}`);
      delete process.env.VAPID_PUBLIC_KEY;
      delete process.env.VAPID_PRIVATE_KEY;
      delete process.env.VAPID_SUBJECT;
    }
  });

  it("never throws when the push can't go out (the tick still has it)", async () => {
    const keys = pushVapidKeys();
    Object.assign(process.env, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey });
    try {
      const failing = (async () => {
        throw new Error("database down");
      }) as <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
      expect(await sendCommMessagePush(failing, "00000000-0000-4000-8000-000000000000")).toEqual({ notifications: 0, sent: 0 });
    } finally {
      delete process.env.VAPID_PUBLIC_KEY;
      delete process.env.VAPID_PRIVATE_KEY;
    }
  });

  it("sends push to the people who weren't looking", async () => {
    const keys = pushVapidKeys();
    Object.assign(process.env, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:support@example.test" });
    try {
      await t.admin.execute(sql`update comm_push_queue set claimed_at = now()`);
      const ecdh = createECDH("prime256v1");
      ecdh.generateKeys();
      const p256dh = ecdh.getPublicKey().toString("base64url");
      await t.admin.execute(sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (${client}, 'https://fcm.googleapis.com/fcm/send/client', ${p256dh}, ${Buffer.alloc(16, 2).toString("base64url")})`);
      const general = pickCommTopic((await as(staff, (tx) => getCommConversation(tx, conv)))!)!.id;
      await as(staff, (tx) => postCommMessage(tx, { topicId: general, body: "Your page is live" }));
      await t.admin.execute(sql`update comm_push_queue set created_at = now() - interval '5 seconds' where claimed_at is null`);
      const sent: string[] = [];
      const fakeFetch = (async (url: string) => {
        sent.push(String(url));
        return new Response(null, { status: 201 });
      }) as unknown as typeof fetch;
      const out = await runCommPush((fn) => withService(t.admin, fn), { fetch: fakeFetch });
      expect(out.notifications).toBe(1);
      expect(sent).toEqual(["https://fcm.googleapis.com/fcm/send/client"]);
    } finally {
      delete process.env.VAPID_PUBLIC_KEY;
      delete process.env.VAPID_PRIVATE_KEY;
      delete process.env.VAPID_SUBJECT;
    }
  });
});
