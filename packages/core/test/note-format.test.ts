import { describe, expect, it } from "vitest";
import { docToNote, noteLinkParts, noteToDoc, parseNoteLine, safeNoteHref, writeNoteLine, type NoteNode, type NoteRun } from "../src/note-format";

const round = (s: string) => docToNote(noteToDoc(s));

describe("team notes: text and document", () => {
  it("a note written in the editor's Markdown comes back exactly as it was", () => {
    const note = [
      "Kick-off done **Dec 11**. Prefers WhatsApp updates.",
      "",
      "### Links",
      "- Brand assets: [Drive folder](https://drive.google.com/drive/folders/abc?usp=sharing)",
      "- Draft: https://crm.example.com/docs/x-1",
      "  - nested",
      "- last",
      "1. one",
      "2. two",
      "",
      "",
      "end",
    ].join("\n");
    expect(round(note)).toBe(note);
    const doc = noteToDoc(note);
    expect(doc.content!.map((n) => n.type)).toEqual(["paragraph", "paragraph", "heading", "bulletList", "orderedList", "paragraph", "paragraph", "paragraph"]);
  });

  it("older plain notes and passwords are shown and saved exactly as typed", () => {
    for (const s of [
      "pass: a**b**c",
      "pass: x[1](2)y*_`~",
      "C:\\Users\\asr\\*.txt",
      "** not bold **",
      "**",
      "2*3*4 = 24",
      "snake_case_name <3 & <b",
      "[todo] ask for access",
      "-no space",
      "2026. a year",
      "Login\tpassword",
      "  indented",
      "#general is a channel",
      "p@ss**word!**",
      "",
    ]) {
      expect(round(s), s).toBe(s);
      const shown = parseNoteLine(s).map((r) => r.text).join("");
      expect(shown, s).toBe(s);
    }
  });

  it("anything typed in the editor survives saving and opening again", () => {
    const lines: NoteRun[][] = [
      [{ text: "**stars**" }],
      [{ text: "[x](https://a.co)", bold: true }],
      [{ text: "un" }, { text: "believ", bold: true }, { text: "able" }],
      [{ text: "go " }, { text: "here ", bold: true }, { text: "now" }],
      [{ text: "see " }, { text: "a [b] \\ c", href: "https://a.co/x_(y)?q=1 2" }],
      [{ text: "bold link", bold: true, href: "https://a.co" }],
      [{ text: "all " , bold: true }, { text: "of", bold: true, href: "https://a.co" }, { text: " it", bold: true }],
      [{ text: "\\**x**" }],
      [{ text: "<b>tag</b>" }],
      [{ text: "a*", bold: true }],
      [{ text: "me@x.co", href: "mailto:me@x.co" }],
    ];
    for (const l of lines) {
      const saved = writeNoteLine(l);
      const back = parseNoteLine(saved);
      expect(back.map((r) => r.text).join(""), saved).toBe(l.map((r) => r.text).join(""));
      expect(writeNoteLine(back), saved).toBe(saved);
      expect(back.some((r) => r.bold), saved).toBe(l.some((r) => r.bold));
      expect(back.some((r) => r.href), saved).toBe(l.some((r) => r.href || r.text.includes("https://")));
    }
    // A paragraph that starts like a list or a heading stays a paragraph.
    for (const text of ["- dash", "1. first", "# hash", "\\- slash", "  - deep"]) {
      const doc: NoteNode = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
      expect(noteToDoc(docToNote(doc)), text).toEqual(doc);
    }
  });

  it("numbers stay the ones typed, and a line under an item belongs to it", () => {
    expect(round("3. three\n4. four\n9. nine")).toBe("3. three\n4. four\n9. nine");
    expect(round("- a\n  more of a\n- b")).toBe("- a\n  more of a\n- b");
  });

  it("opens web, email and phone links only", () => {
    expect(safeNoteHref("example.com/x")).toBe("https://example.com/x");
    expect(safeNoteHref("me@example.com")).toBe("mailto:me@example.com");
    expect(safeNoteHref("tel:+9198")).toBe("tel:+9198");
    for (const bad of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc", "", "hello", " java\nscript:x"]) expect(safeNoteHref(bad), bad).toBeNull();
    expect(parseNoteLine("[x](javascript:alert(1))")).toEqual([{ text: "[x](javascript:alert(1))" }]);
  });

  it("an address whose link was removed stays plain, and only that one", () => {
    const saved = "Old: [https://a.co/x]() new: https://a.co/x";
    expect(parseNoteLine(saved)).toEqual([{ text: "Old: " }, { text: "https://a.co/x", plain: true }, { text: " new: " }, { text: "https://a.co/x", href: "https://a.co/x" }]);
    expect(round(saved)).toBe(saved);
    for (const s of ["[www.a.co]()", "**[https://a.co]()**", "- [https://a.co/b_(c)]()", "### [https://a.co]() x"]) expect(round(s), s).toBe(s);
    // Bold, brackets, and what's typed after or into it.
    expect(parseNoteLine(writeNoteLine([{ text: "https://a.co/[1]/x", plain: true }]))).toEqual([{ text: "https://a.co/[1]/x", plain: true }]);
    expect(parseNoteLine(writeNoteLine([{ text: "https://a.co", plain: true }, { text: "/more" }])).map((r) => r.href ?? null)).toEqual([null, null]);
    expect(writeNoteLine([{ text: "https://a.co is old", plain: true }])).toBe("[https://a.co]() is old");
    // Never marked: an address typed or pasted is still a link, and other text in brackets stays as typed.
    expect(parseNoteLine(writeNoteLine([{ text: "https://a.co" }]))).toEqual([{ text: "https://a.co", href: "https://a.co" }]);
    for (const s of ["[todo]()", "f[0]()", "[x https://a.co]()"]) expect(parseNoteLine(s).map((r) => r.text).join(""), s).toBe(s);
  });

  it("finds addresses in running text without the punctuation after them", () => {
    expect(parseNoteLine("see https://a.co/b_(c). ok")).toEqual([{ text: "see " }, { text: "https://a.co/b_(c)", href: "https://a.co/b_(c)" }, { text: ". ok" }]);
    expect(noteLinkParts("Review the [sales page draft](https://docs.google.com/d/1) and www.a.co")).toEqual([
      { text: "Review the " },
      { text: "sales page draft", href: "https://docs.google.com/d/1" },
      { text: " and " },
      { text: "www.a.co", href: "https://www.a.co" },
    ]);
    expect(noteLinkParts("Write **copy** [v2](draft)")).toEqual([{ text: "Write **copy** [v2](draft)" }]);
  });
});
