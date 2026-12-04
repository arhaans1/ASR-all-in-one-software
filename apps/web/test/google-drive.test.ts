import { describe, expect, it, vi } from "vitest";
import { DOC_MIME, driveDocText, driveImageFile } from "../src/lib/google-drive";

const fake = (body: string | Blob, status = 200) => vi.fn(async () => new Response(body, { status }));

describe("Google Drive import (browser helpers, mocked fetch)", () => {
  it("exports Docs and Slides as text and Sheets as CSV, with the person's token", async () => {
    const f = fake("Hello");
    expect(await driveDocText("tok", { id: "d1", name: "Script", mimeType: DOC_MIME.doc }, f as never)).toBe("Hello");
    expect(f).toHaveBeenCalledWith("https://www.googleapis.com/drive/v3/files/d1/export?mimeType=text%2Fplain", { headers: { Authorization: "Bearer tok" } });
    await driveDocText("tok", { id: "s1", name: "Sheet", mimeType: DOC_MIME.sheet }, f as never);
    expect(f.mock.calls[1]![0]).toContain("/s1/export?mimeType=text%2Fcsv");
    await driveDocText("tok", { id: "t1", name: "notes.txt", mimeType: "text/plain" }, f as never);
    expect(f.mock.calls[2]![0]).toBe("https://www.googleapis.com/drive/v3/files/t1?alt=media");
  });
  it("refuses other files and explains Google's refusals", async () => {
    await expect(driveDocText("tok", { id: "p", name: "a.pdf", mimeType: "application/pdf" }, fake("") as never)).rejects.toThrow(/isn't a Google Doc/);
    await expect(driveDocText("tok", { id: "d", name: "x", mimeType: DOC_MIME.doc }, fake("no", 403) as never)).rejects.toThrow(/didn't let us open/);
  });
  it("images: checks type and size, returns a File", async () => {
    const file = await driveImageFile("tok", { id: "i1", name: "hero.png", mimeType: "image/png", sizeBytes: 10 }, fake(new Blob(["png"])) as never);
    expect(file.name).toBe("hero.png");
    expect(file.type).toBe("image/png");
    await expect(driveImageFile("tok", { id: "i2", name: "big.png", mimeType: "image/png", sizeBytes: 11 * 1024 * 1024 }, fake("") as never)).rejects.toThrow(/over 10 MB/);
    await expect(driveImageFile("tok", { id: "i3", name: "a.svg", mimeType: "image/svg+xml" }, fake("") as never)).rejects.toThrow(/isn't a PNG/);
  });
});
