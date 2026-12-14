// content.popups on builder (v2) pages, as W4's page-popups.ts schema (docs/FUNNELS.md "Pop-ups"): older saved pages keep
// reading, a bad pop-up no longer takes the others with it, and what the builder writes reads back the same.
import { describe, expect, it } from "vitest";
import { parsePageContent, readPageContent, readPagePopups } from "../src/page-schema";
import { applyPagePopups, pagePopups, pagePopupsSchema, type PagePopupEntry } from "../src/page-popups";
import { readContentV2 } from "../src/page-tree/ops";

const FORM = "11111111-1111-4111-8111-111111111111";
const FORM2 = "22222222-2222-4222-8222-222222222222";
const CAL = "33333333-3333-4333-8333-333333333333";
const tree = (extra: Record<string, unknown> = {}) => ({
  version: 2,
  theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
  seo: { title: "Pop-up page", description: "" },
  root: [{ id: "s1", type: "section", props: {}, children: [{ id: "h1", type: "heading", props: { text: "Hello", level: 1 } }] }],
  ...extra,
});
const entry = (over: Partial<PagePopupEntry> & { id: string }): Record<string, unknown> => ({ name: "Apply now", formId: FORM, ...over });

describe("pop-ups on builder (v2) pages", () => {
  it("an older pop-up without today's settings reads with their defaults", () => {
    const content = parsePageContent(tree({ popups: [{ id: "pp-exit1", name: "Exit offer", formId: FORM }] }));
    expect(content.popups).toEqual([{ id: "pp-exit1", name: "Exit offer", formId: FORM, trigger: "click", frequency: "visit", size: "md", position: "center" }]);
  });

  it("the older single `popup` stays readable as the main pop-up (\"#popup\")", () => {
    const content = parsePageContent(tree({ popup: { formId: FORM, heading: "Reserve your spot", subheading: null } }));
    const list = pagePopups(content);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "main", formId: FORM, heading: "Reserve your spot" });
  });

  it("what the builder writes (applyPagePopups) reads back as the same list", () => {
    const list = pagePopupsSchema.parse([
      { id: "main", name: "Main", formId: FORM, heading: "Join" },
      { id: "pp-book1", name: "Book a call", formId: null, calendarId: CAL, trigger: "delay", delaySeconds: 5 },
    ]);
    const saved = parsePageContent(applyPagePopups(parsePageContent(tree()), list));
    expect(pagePopups(saved).map((p) => [p.id, p.formId, p.calendarId ?? null, p.trigger])).toEqual([
      ["main", FORM, null, "click"],
      ["pp-book1", null, CAL, "delay"],
    ]);
    // Read again as stored: still one list, the main pop-up not twice.
    expect(pagePopups(readContentV2(JSON.parse(JSON.stringify(saved))))).toHaveLength(2);
  });

  it("saving checks the list as a whole: a bad pop-up stops the save", () => {
    expect(() => parsePageContent(tree({ popups: [entry({ id: "pp-good1" }), entry({ id: "pp-good1", name: "Same id" })] }))).toThrow();
    expect(() => parsePageContent(tree({ popups: [entry({ id: "not-an-id" })] }))).toThrow();
  });

  it("reading keeps every pop-up that reads and says how many were left out; the page itself is kept", () => {
    const { content, issues } = readPageContent(
      tree({
        popups: [
          entry({ id: "pp-good1" }),
          entry({ id: "pp-good1", name: "Same id" }),
          entry({ id: "Bad Id" }),
          entry({ id: "pp-both1", calendarId: CAL }),
          entry({ id: "pp-none1", formId: null }),
          entry({ id: "pp-good2", formId: FORM2, trigger: "exit" }),
        ],
      }),
    );
    expect(content.popups?.map((p) => p.id)).toEqual(["pp-good1", "pp-good2"]);
    expect(content.root?.[0]?.id).toBe("s1");
    expect(issues).toContain("4 pop-ups couldn't be read and were left out.");
  });

  it("readPagePopups: a list past the limit keeps the first ten; anything that isn't a list reads as none", () => {
    const many = Array.from({ length: 12 }, (_, i) => entry({ id: `pp-many${i}` }));
    expect(readPagePopups(many)).toMatchObject({ dropped: 2 });
    expect(readPagePopups(many).popups).toHaveLength(10);
    expect(readPagePopups("nope")).toEqual({ popups: [], dropped: 0 });
  });

  it("a v1 page's pop-ups come along when it opens in the builder", () => {
    const v1 = {
      theme: { primaryColor: "#4f46e5", style: "light", font: "sans" },
      seo: { title: "Old page", description: "" },
      sections: [],
      popup: { formId: FORM, heading: "Join", subheading: null },
      popups: [entry({ id: "pp-exit1", formId: FORM2, trigger: "exit" })],
    };
    const v2 = readContentV2(v1);
    expect(pagePopups(v2).map((p) => p.id)).toEqual(["main", "pp-exit1"]);
    expect(pagePopups(parsePageContent(v2)).map((p) => p.id)).toEqual(["main", "pp-exit1"]);
  });
});
