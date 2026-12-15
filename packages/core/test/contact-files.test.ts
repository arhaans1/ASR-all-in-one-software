import { describe, expect, it } from "vitest";
import {
  checkContactFileBytes,
  cleanFileName,
  contactFileKind,
  contactFileNameFor,
  contactFileOpensInline,
  contactFilePath,
  contactFileProblem,
  contactFileStore,
  contactFileType,
  formatFileSize,
  isContactFilePath,
} from "../src/contact-files";

const SUB = "11111111-1111-4111-8111-111111111111";
const CONTACT = "22222222-2222-4222-8222-222222222222";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF");

describe("contact files: types and names", () => {
  it("takes the types the bucket takes, by declared type or by extension", () => {
    expect(contactFileType({ name: "a.pdf", type: "application/pdf" })).toBe("application/pdf");
    expect(contactFileType({ name: "photo.jpg", type: "image/jpg" })).toBe("image/jpeg");
    expect(contactFileType({ name: "pack.zip", type: "application/x-zip-compressed" })).toBe("application/zip");
    // Windows often sends no type for Office files: the extension decides.
    expect(contactFileType({ name: "Brief.DOCX", type: "" })).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    expect(contactFileType({ name: "site.html", type: "text/html" })).toBeNull();
    expect(contactFileType({ name: "logo.svg", type: "image/svg+xml" })).toBeNull();
    expect(contactFileType({ name: "run.exe", type: "" })).toBeNull();
  });

  it("explains why a picked file can't be added", () => {
    expect(contactFileProblem({ name: "a.pdf", size: 1000, type: "application/pdf" })).toBeNull();
    expect(contactFileProblem({ name: "a.pdf", size: 0, type: "application/pdf" })).toMatch(/empty/);
    expect(contactFileProblem({ name: "a.pdf", size: 25 * 1024 * 1024 + 1, type: "application/pdf" })).toMatch(/25 MB/);
    expect(contactFileProblem({ name: "a.html", size: 10, type: "text/html" })).toMatch(/can't be added/);
  });

  it("picks an icon kind, opens images and PDFs in the browser, and shows sizes", () => {
    expect(contactFileKind("image/png")).toBe("image");
    expect(contactFileKind("application/pdf")).toBe("pdf");
    expect(contactFileKind("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe("sheet");
    expect(contactFileOpensInline("image/webp")).toBe(true);
    expect(contactFileOpensInline("image/heic")).toBe(false);
    expect(contactFileOpensInline("application/pdf")).toBe(true);
    expect(contactFileOpensInline("application/zip")).toBe(false);
    expect(formatFileSize(22)).toBe("22 B");
    expect(formatFileSize(300)).toBe("300 B");
    expect(formatFileSize(1024)).toBe("1 KB");
    expect(formatFileSize(5_000)).toBe("5 KB");
    expect(formatFileSize(2_500_000)).toBe("2.4 MB");
  });

  it("keeps files in the contact's own folder", () => {
    const path = contactFilePath(SUB, CONTACT, "My brief (final).pdf");
    expect(isContactFilePath(SUB, CONTACT, path)).toBe(true);
    expect(isContactFilePath(SUB, "33333333-3333-4333-8333-333333333333", path)).toBe(false);
    expect(isContactFilePath(SUB, CONTACT, `${SUB}/${CONTACT}/not-a-uuid/a.pdf`)).toBe(false);
    expect(isContactFilePath(SUB, CONTACT, `${SUB}/${CONTACT}/../x/a.pdf`)).toBe(false);
    expect(isContactFilePath(SUB, CONTACT, `${SUB}/${CONTACT}/a.pdf`)).toBe(false);
    expect(cleanFileName("  bad\u0000name.pdf ")).toBe("badname.pdf");
    expect(cleanFileName("\u0001")).toBe("file");
  });
});

describe("contact files over MCP: checked by their bytes", () => {
  it("accepts images and documents by what they are, not what they're called", () => {
    expect(checkContactFileBytes(PNG, "anything.pdf")).toBe("image/png");
    expect(checkContactFileBytes(PDF, "contract")).toBe("application/pdf");
    expect(contactFileNameFor("contract", "application/pdf")).toBe("contract.pdf");
    expect(contactFileNameFor("anything.pdf", "image/png")).toBe("anything.png");
    expect(contactFileNameFor("photo.png", "image/png")).toBe("photo.png");
  });

  it("refuses empty, unknown and HTML files", () => {
    expect(() => checkContactFileBytes(Buffer.alloc(0), "a.pdf")).toThrow(/empty/);
    expect(() => checkContactFileBytes(Buffer.from("<html><script>alert(1)</script></html>"), "a.html")).toThrow(/Over the connector/);
  });
});

describe("contact file store (server key, MCP only)", () => {
  const env = { NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co/", SUPABASE_SECRET_KEY: "test-key" };

  it("uploads without overwriting, signs short links and removes files in the contact-files bucket", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("/object/sign/")) return new Response(JSON.stringify({ signedURL: "/object/sign/contact-files/a/b.pdf?token=t" }));
      return new Response("{}");
    }) as unknown as typeof fetch;
    const store = contactFileStore(env, fake);
    await store.put(`${SUB}/${CONTACT}/f/My file.pdf`, PDF, "application/pdf");
    expect(calls[0]!.url).toBe(`https://x.supabase.co/storage/v1/object/contact-files/${SUB}/${CONTACT}/f/My%20file.pdf`);
    expect((calls[0]!.init.headers as Record<string, string>)["x-upsert"]).toBe("false");
    const link = await store.signedUrl("a/b.pdf", 600, "b.pdf");
    expect(link).toBe("https://x.supabase.co/storage/v1/object/sign/contact-files/a/b.pdf?token=t&download=b.pdf");
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ expiresIn: 600 });
    await store.remove(["a/b.pdf"]);
    expect(calls[2]!.init.method).toBe("DELETE");
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({ prefixes: ["a/b.pdf"] });
    await store.remove([]);
    expect(calls).toHaveLength(3);
  });

  it("says so when Storage isn't set up", async () => {
    await expect(contactFileStore({}, fetch).put("a/b", PDF, "application/pdf")).rejects.toThrow(/isn't set up/);
  });
});
