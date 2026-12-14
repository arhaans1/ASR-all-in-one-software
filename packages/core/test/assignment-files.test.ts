import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  assignmentFileStore,
  assignmentUploadKind,
  finishAssignmentUpload,
  ownAssignmentPath,
  prepareAssignmentFile,
  type AssignmentFileStore,
} from "../src/assignment-files";

// Files on assignment answers (docs/COURSES.md "Assignments"): what can be attached, and the server's check of each
// upload before an answer lists it.
const SUB = "11111111-1111-4111-8111-111111111111";
const STUDENT = "22222222-2222-4222-8222-222222222222";
const ID = "33333333-3333-4333-8333-333333333333";

/** A ZIP with stored entries: enough for the Office checks (as in library.test.ts). */
function zip(names: string[]): Buffer {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const n of names) {
    const name = enc.encode(n);
    const local = new Uint8Array(30 + name.length);
    new DataView(local.buffer).setUint32(0, 0x04034b50, true);
    new DataView(local.buffer).setUint16(26, name.length, true);
    local.set(name, 30);
    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    parts.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const cdSize = centrals.reduce((s, c) => s + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, names.length, true);
  ev.setUint16(10, names.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  return Buffer.concat([...parts, ...centrals, eocd]);
}

const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");
const docx = zip(["[Content_Types].xml", "word/document.xml"]);
const macro = zip([
  "[Content_Types].xml",
  "word/document.xml",
  "word/vbaProject.bin",
]);
const png = () =>
  sharp({
    create: { width: 40, height: 30, channels: 3, background: "#cc3366" },
  })
    .png()
    .toBuffer();

function fakeStore(files: Record<string, Buffer>) {
  const removed: string[] = [];
  const store: AssignmentFileStore = {
    async put(path, data) {
      files[path] = data;
    },
    async get(path, max) {
      const f = files[path];
      return f && f.length <= max ? f : null;
    },
    async uploadUrl(path) {
      return `https://storage.test/upload/${path}`;
    },
    async remove(paths) {
      for (const p of paths) {
        removed.push(p);
        delete files[p];
      }
    },
    async signedUrl(path) {
      return `https://storage.test/${path}`;
    },
  };
  return { store, removed, files };
}

describe("assignment files", () => {
  it("are offered by name: documents and photos only", () => {
    expect(assignmentUploadKind("Plan.PDF")).toEqual({
      ext: "pdf",
      contentType: "application/pdf",
    });
    expect(assignmentUploadKind("notes.docx")?.ext).toBe("docx");
    expect(assignmentUploadKind("IMG_0001.jpeg")).toEqual({
      ext: "jpg",
      contentType: "image/jpeg",
    });
    expect(assignmentUploadKind("IMG_0002.HEIC")?.contentType).toBe(
      "image/heic",
    );
    for (const bad of [
      "virus.exe",
      "page.html",
      "slides.ppt",
      "macro.docm",
      "noext",
    ])
      expect(assignmentUploadKind(bad)).toBeNull();
  });

  it("paths are the student's own folder, a random name and a known type", () => {
    expect(ownAssignmentPath(`${SUB}/${STUDENT}/${ID}.pdf`, SUB, STUDENT)).toBe(
      true,
    );
    expect(ownAssignmentPath(`${SUB}/${STUDENT}/${ID}.jpg`, SUB, STUDENT)).toBe(
      true,
    );
    expect(ownAssignmentPath(`${SUB}/${ID}/${ID}.pdf`, SUB, STUDENT)).toBe(
      false,
    );
    expect(
      ownAssignmentPath(`${SUB}/${STUDENT}/../${ID}.pdf`, SUB, STUDENT),
    ).toBe(false);
    expect(
      ownAssignmentPath(`${SUB}/${STUDENT}/${ID}.html`, SUB, STUDENT),
    ).toBe(false);
  });

  it("are checked by their bytes; photos become WebP", async () => {
    expect(await prepareAssignmentFile(pdf, "My plan.pdf")).toMatchObject({
      name: "My plan.pdf",
      type: "application/pdf",
      ext: "pdf",
    });
    expect(await prepareAssignmentFile(docx, "notes.docx")).toMatchObject({
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ext: "docx",
    });
    await expect(prepareAssignmentFile(macro, "notes.docx")).rejects.toThrow(
      "macros",
    );
    await expect(
      prepareAssignmentFile(
        Buffer.from("<html><script>x</script></html>"),
        "page.pdf",
      ),
    ).rejects.toThrow("isn't a file we can take");
    await expect(
      prepareAssignmentFile(Buffer.alloc(0), "empty.pdf"),
    ).rejects.toThrow("is empty");
    await expect(
      prepareAssignmentFile(
        Buffer.concat([pdf, Buffer.alloc(10 * 1024 * 1024)]),
        "big.pdf",
      ),
    ).rejects.toThrow("over 10 MB");
    const photo = await prepareAssignmentFile(
      await png(),
      "C:\\fakepath\\chart.png",
    );
    expect(photo).toMatchObject({
      name: "chart.webp",
      type: "image/webp",
      ext: "webp",
    });
    expect((await sharp(photo.data).metadata()).format).toBe("webp");
  });

  it("an upload is read back: documents stay where they are, photos are stored again as WebP, anything else is removed", async () => {
    const at = (ext: string, n: string) =>
      `${SUB}/${STUDENT}/${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}.${ext}`;
    const { store, removed, files } = fakeStore({
      [at("pdf", "a")]: pdf,
      [at("jpg", "b")]: await png(),
      [at("docx", "c")]: pdf,
      [at("pdf", "d")]: Buffer.from("not a pdf"),
    });

    expect(
      await finishAssignmentUpload(
        store,
        SUB,
        STUDENT,
        at("pdf", "a"),
        "Plan.pdf",
      ),
    ).toEqual({
      path: at("pdf", "a"),
      name: "Plan.pdf",
      size: pdf.length,
      type: "application/pdf",
    });
    expect(removed).toEqual([]);

    const photo = await finishAssignmentUpload(
      store,
      SUB,
      STUDENT,
      at("jpg", "b"),
      "IMG_1.jpg",
    );
    expect(photo).toMatchObject({ name: "IMG_1.webp", type: "image/webp" });
    expect(photo.path).toMatch(
      new RegExp(`^${SUB}/${STUDENT}/[0-9a-f-]{36}\\.webp$`),
    );
    expect(files[photo.path]).toBeDefined();
    expect(removed).toEqual([at("jpg", "b")]);

    // A PDF uploaded as a Word file, a file that isn't what it says, one that never arrived, another student's.
    await expect(
      finishAssignmentUpload(
        store,
        SUB,
        STUDENT,
        at("docx", "c"),
        "notes.docx",
      ),
    ).rejects.toThrow("isn't the kind of file");
    await expect(
      finishAssignmentUpload(store, SUB, STUDENT, at("pdf", "d"), "x.pdf"),
    ).rejects.toThrow("isn't a file we can take");
    await expect(
      finishAssignmentUpload(store, SUB, STUDENT, at("pdf", "e"), "x.pdf"),
    ).rejects.toThrow("didn't arrive");
    await expect(
      finishAssignmentUpload(store, SUB, ID, at("pdf", "a"), "x.pdf"),
    ).rejects.toThrow("didn't work");
    expect(removed).toEqual([
      at("jpg", "b"),
      at("docx", "c"),
      at("pdf", "d"),
      at("pdf", "e"),
    ]);
    expect(files[at("pdf", "a")]).toBeDefined();
  });

  it("talks to Supabase Storage's API with the server key, in the private bucket only", async () => {
    const calls: {
      url: string;
      method: string;
      headers: Record<string, string>;
      body?: unknown;
    }[] = [];
    const f = (async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method ?? "GET",
        headers: init.headers as Record<string, string>,
        body: init.body,
      });
      if (url.includes("/object/upload/sign/"))
        return Response.json({
          url: "/object/upload/sign/assignment-files/a/b.pdf?token=t1",
          token: "t1",
        });
      if (url.includes("/object/sign/"))
        return Response.json({
          signedURL: "/object/sign/assignment-files/a/b.pdf?token=t2",
        });
      if (url.endsWith("/missing.pdf"))
        return new Response("{}", { status: 400 });
      if (init.method === undefined)
        return new Response(pdf, {
          headers: { "content-length": String(pdf.length) },
        });
      return Response.json({});
    }) as typeof fetch;
    const store = assignmentFileStore(
      {
        NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co/",
        SUPABASE_SECRET_KEY: "sb_secret_test",
      },
      f,
    );

    expect(await store.uploadUrl("a/b c.pdf")).toBe(
      "https://x.supabase.co/storage/v1/object/upload/sign/assignment-files/a/b.pdf?token=t1",
    );
    expect(calls[0]).toMatchObject({
      url: "https://x.supabase.co/storage/v1/object/upload/sign/assignment-files/a/b%20c.pdf",
      method: "POST",
    });
    expect(calls[0]!.headers.authorization).toBe("Bearer sb_secret_test");
    expect((await store.get("a/b.pdf", 1024))?.subarray(0, 5).toString()).toBe(
      "%PDF-",
    );
    expect(await store.get("a/b.pdf", 10)).toBeNull();
    expect(await store.get("a/missing.pdf", 1024)).toBeNull();
    expect(await store.signedUrl("a/b.pdf", 600, "My plan.pdf")).toBe(
      "https://x.supabase.co/storage/v1/object/sign/assignment-files/a/b.pdf?token=t2&download=My%20plan.pdf",
    );
    expect(JSON.parse(String(calls.at(-1)!.body))).toEqual({ expiresIn: 600 });
    await store.put("a/c.webp", Buffer.from("x"), "image/webp");
    expect(calls.at(-1)).toMatchObject({
      url: "https://x.supabase.co/storage/v1/object/assignment-files/a/c.webp",
      method: "POST",
    });
    expect(calls.at(-1)!.headers["content-type"]).toBe("image/webp");
    await store.remove(["a/c.webp"]);
    expect(calls.at(-1)).toMatchObject({
      url: "https://x.supabase.co/storage/v1/object/assignment-files",
      method: "DELETE",
      body: JSON.stringify({ prefixes: ["a/c.webp"] }),
    });
    const n = calls.length;
    await store.remove([]);
    expect(calls).toHaveLength(n);

    // Without the key nothing is sent and the student is told plainly.
    await expect(
      assignmentFileStore(
        { NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co" },
        f,
      ).uploadUrl("a/b.pdf"),
    ).rejects.toThrow("File uploads aren't set up yet");
  });
});
