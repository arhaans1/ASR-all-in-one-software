import { describe, expect, it } from "vitest";
import { isDocxFile, isLegacyWordFile, LIBRARY_DOCX_PREVIEW_MAX_BYTES } from "../src/library-client";
import { DOCX_MAX_BYTES } from "../src/doc-import";

/** docs/ONBOARDING-REVAMP.md §4 "Word files": which Library files get the Word preview and "Open in Docs". */
describe("Library Word files", () => {
  const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

  it("knows .docx files by type, or by name when the type is generic", () => {
    expect(isDocxFile({ mime: DOCX, name: "Plan" })).toBe(true);
    expect(isDocxFile({ mime: "application/octet-stream", name: "Plan.DOCX" })).toBe(true);
    expect(isDocxFile({ mime: "", name: "plan.docx" })).toBe(true);
    // A real type wins over the name.
    expect(isDocxFile({ mime: "application/pdf", name: "plan.docx" })).toBe(false);
    expect(isDocxFile({ mime: "image/png", name: "plan.docx" })).toBe(false);
    expect(isDocxFile({ mime: "application/msword", name: "plan.doc" })).toBe(false);
    expect(isDocxFile({ mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: "plan.xlsx" })).toBe(false);
  });

  it("keeps old .doc files download-only", () => {
    expect(isLegacyWordFile({ mime: "application/msword", name: "old" })).toBe(true);
    expect(isLegacyWordFile({ mime: "application/octet-stream", name: "old.doc" })).toBe(true);
    expect(isLegacyWordFile({ mime: DOCX, name: "new.docx" })).toBe(false);
    expect(isLegacyWordFile({ mime: "application/octet-stream", name: "new.docx" })).toBe(false);
  });

  it("previews and opens files up to Docs' own import limit", () => {
    expect(LIBRARY_DOCX_PREVIEW_MAX_BYTES).toBe(DOCX_MAX_BYTES);
  });
});
