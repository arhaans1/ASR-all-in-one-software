import { Document, Packer, Paragraph } from "docx";
import { describe, expect, it } from "vitest";
import { docxBriefText } from "../src/ai-builder/brief";

// docs/AI-BUILDER.md "The builder screen": a Word brief attached to a Build with AI message goes in as its text.
describe("docxBriefText", () => {
  it("reads a Word document's paragraphs as lines", async () => {
    const doc = new Document({ sections: [{ children: [new Paragraph("Brief: dental clinic in Pune"), new Paragraph(""), new Paragraph(""), new Paragraph("Pages: home, services")] }] });
    const bytes = new Uint8Array(await Packer.toBuffer(doc));
    const { text, truncated } = await docxBriefText(bytes);
    expect(text).toBe("Brief: dental clinic in Pune\n\nPages: home, services");
    expect(truncated).toBe(false);
  });

  it("keeps the first 20,000 characters of a long brief", async () => {
    const doc = new Document({ sections: [{ children: Array.from({ length: 300 }, (_, i) => new Paragraph(`Line ${i} `.padEnd(100, "x"))) }] });
    const { text, truncated } = await docxBriefText(new Uint8Array(await Packer.toBuffer(doc)));
    expect(text.length).toBe(20_000);
    expect(truncated).toBe(true);
  });

  it("refuses files that aren't Word documents", async () => {
    await expect(docxBriefText(new TextEncoder().encode("just text"))).rejects.toThrow("isn't a Word document");
    await expect(docxBriefText(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]))).rejects.toThrow("couldn't be read");
  });
});
