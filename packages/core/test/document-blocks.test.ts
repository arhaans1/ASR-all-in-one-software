import { describe, expect, it } from "vitest";
import { DOCUMENT_BLOCK_GUIDE, DOCUMENT_BLOCK_SNIPPETS, DOCUMENT_BLOCKS, documentPalette, documentSegments, editorialOpening, hasLead, renderDocumentPdf, subtitleRuns, type DocumentSegment } from "../src";
import { documentTextPdf, PdfPanels } from "../src/document-text";
import { contrastRatio } from "../src/portal-colors";
import { PROPOSAL_TEXT, proposalSample } from "./proposal-sample";

const KEYS = ["text", "stack", "ul", "ol", "table", "body", "columns"];
const flat = (n: unknown): string => (typeof n === "string" ? n : Array.isArray(n) ? n.map(flat).join("|") : n && typeof n === "object" ? Object.entries(n).filter(([k]) => KEYS.includes(k)).map(([, v]) => flat(v)).join("|") : "");
const block = (text: string) => documentSegments(text).find((s) => s.type !== "text") as Exclude<DocumentSegment, { type: "text" } | { type: "meta" }>;
const pages = (pdf: Buffer) => (pdf.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length;

describe("visual blocks as typed", () => {
  it("reads every block, in order with the text around them", () => {
    const s = documentSegments(PROPOSAL_TEXT);
    expect(s.filter((x) => x.type !== "text").map((x) => x.type)).toEqual(["meta", "steps", "stats", "scope", "cards", "grid", "callout"]);
    const meta = s[0] as Extract<DocumentSegment, { type: "meta" }>;
    // Only the first colon divides a row.
    expect(meta.rows[2]).toEqual({ label: "Service", value: "End-to-end CAM funnel: low-ticket course, community and high-ticket upsell" });
    const steps = block(":::steps\n### One\nText\n### Two {highlight}\nMore\n^ EARLY: calls\n^ LATER: groups\n:::");
    expect(steps.items).toEqual([
      { lead: "", title: "One", text: "Text", highlight: false, notes: [] },
      { lead: "", title: "Two", text: "More", highlight: true, notes: ["EARLY: calls", "LATER: groups"] },
    ]);
    expect(block(":::stats\n### 2x+ | ROAS\nTarget\n:::").items[0]).toMatchObject({ lead: "2x+", title: "ROAS", text: "Target" });
    expect(block(":::cards\n### STAGE 1 | Calls\n- a\n- b\n:::").items[0]).toMatchObject({ lead: "STAGE 1", title: "Calls", text: "- a\n- b" });
    expect(block(":::scope start=6\n### Reports\n- Weekly\n:::")).toMatchObject({ start: 6 });
    expect(block(":::callout\n### 14 | working days\nMonday to Friday.\n:::").items).toMatchObject([{ lead: "14", title: "working days", text: "Monday to Friday." }]);
  });

  it("forgives how people and AI apps type them", () => {
    expect(documentSegments("::: Steps\n### A\n:::").map((s) => s.type)).toEqual(["steps"]);
    expect(block(":::steps\nMeta ads | India only\nCourse | Sells\n:::").items.map((i) => [i.title, i.text])).toEqual([["Meta ads", "India only"], ["Course", "Sells"]]);
    // Never closed: the next section ends it.
    expect(documentSegments(":::steps\n### A\ntext\n\n## Next\n\nGoes on").map((s) => s.type)).toEqual(["steps", "text"]);
    // A merge field with nothing in it leaves its row out; an empty block shows nothing.
    expect(documentSegments(":::meta\nPrepared for: \nMarket: India\n:::")).toEqual([{ type: "meta", rows: [{ label: "Market", value: "India" }] }]);
    expect(documentSegments(":::grid\n:::")).toEqual([]);
  });

  it("leaves everything else as it was", () => {
    for (const text of ["SCOPE\nLine two\n\n    Indented\nTotal\n-----\nA | B", ":::warning\nnot one of ours\n:::", "Ratio 3:::1", "```\n:::steps\n### A\n:::\n```"]) expect(documentSegments(text)).toEqual([{ type: "text", text }]);
    expect(documentSegments(null)).toEqual([]);
  });

  it("the editor's ready-made blocks and the guide for AI apps cover and use every block rightly", () => {
    expect(DOCUMENT_BLOCK_SNIPPETS.map((s) => s.name)).toEqual([...DOCUMENT_BLOCKS]);
    for (const s of DOCUMENT_BLOCK_SNIPPETS) expect(documentSegments(s.text).map((x) => x.type)).toEqual([s.name]);
    const examples = documentSegments(DOCUMENT_BLOCK_GUIDE).filter((s) => s.type !== "text");
    expect(new Set(examples.map((s) => s.type))).toEqual(new Set(DOCUMENT_BLOCKS));
  });

  it("a subtitle shows the client's name, or what's between **, in the accent colour", () => {
    expect(subtitleRuns("for Dr Ishita Kaul", ["Dr Ishita Kaul"])).toEqual([{ text: "for ", accent: false }, { text: "Dr Ishita Kaul", accent: true }]);
    expect(subtitleRuns("Growth plan **2027**", ["Asha"])).toEqual([{ text: "Growth plan ", accent: false }, { text: "2027", accent: true }]);
    expect(subtitleRuns("A plan", [null])).toEqual([{ text: "A plan", accent: false }]);
    expect(subtitleRuns("  ", ["Asha"])).toEqual([]);
  });

  it("an opening sentence stands larger only when it's one", () => {
    const sentence = "We will build and run a complete funnel for you, from the first ad to the last call.";
    expect(hasLead(`## Objective\n\n${sentence}\n\nMore.`)).toBe(true);
    expect(hasLead(`- ${sentence}`)).toBe(false);
    expect(hasLead("Short.")).toBe(false);
  });
});

describe("visual blocks in the PDF", () => {
  const look = documentPalette("#d45b43", "editorial");
  const words: Record<string, string[]> = {
    meta: ["PREPARED FOR", "Dr Ishita Kaul", "MARKET"],
    steps: ["01", "Meta ads", "India only", "04", "High-ticket programme", "EARLY: 1-to-1 sales calls"],
    stats: ["2x+", "ROAS on the low-ticket course", "8%+", "We plan, build"],
    scope: ["01", "Offer and low-ticket strategy", "Position your expertise", "06"],
    cards: ["STAGE 1", "One-to-one sales calls", "You close using"],
    grid: ["Funnels and pages", "Sales pages, checkout", "Automations and AI"],
    callout: ["14", "working days to build and launch", "Monday to Friday only"],
  };
  for (const name of DOCUMENT_BLOCKS)
    it(`${name}: its words are drawn, without the signs around them`, async () => {
      const text = new RegExp(`:::${name}\\n[\\s\\S]*?\\n:::`).exec(PROPOSAL_TEXT)![0];
      const drawn = flat(documentTextPdf(text, look));
      for (const w of words[name]!) expect(drawn).toContain(w);
      expect(drawn).not.toMatch(/:::|###|\{highlight\}|\^/);
      for (const style of ["editorial", "classic"] as const) {
        const pdf = await renderDocumentPdf(proposalSample({ body: text, lines: [], style }), { download: async () => { throw new Error("offline"); } });
        expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
      }
    });

  it("measures the rounded cards with the text's own size, so nothing runs out of them", async () => {
    const seen: PdfPanels[] = [];
    await PdfPanels.build((p) => (seen.push(p), [{ stack: documentTextPdf(":::cards\n### A | One\n- a\n### B | Two\n- a\n- b\n- c\n:::", look, 483, { panels: p, base: { fontSize: 14, lineHeight: 2 } }) }]), {});
    expect(seen).toHaveLength(2);
    const small: PdfPanels[] = [];
    await PdfPanels.build((p) => (small.push(p), [{ stack: documentTextPdf(":::cards\n### A | One\n- a\n### B | Two\n- a\n- b\n- c\n:::", look, 483, { panels: p, base: { fontSize: 8, lineHeight: 1 } }) }]), {});
    const tallest = (p: PdfPanels) => Math.max(...(p as unknown as { heights: number[] }).heights);
    expect(tallest(seen[1]!)).toBeGreaterThan(tallest(small[1]!) * 1.5);
  });

  it("the whole proposal, in both styles, with any accent and in other alphabets", async () => {
    const pdf = await renderDocumentPdf(proposalSample(), { download: async () => { throw new Error("offline"); } });
    expect(pages(pdf)).toBe(4);
    expect(pdf.toString("latin1")).toMatch(/Poppins-Bold/);
    const other = await renderDocumentPdf(proposalSample({ notes: "Привет", style: "classic", accentColor: "#facc15" }), { download: async () => { throw new Error("offline"); } });
    expect(other.toString("latin1")).not.toMatch(/Poppins/);
  });

  it("opens with who it's for, unless its text has its own details", () => {
    expect(editorialOpening(proposalSample()).meta).toEqual([]);
    const o = editorialOpening(proposalSample({ body: "Hello" }));
    expect(o.meta.map((r) => r.label)).toEqual(["Prepared for", "Prepared by", "Number", "Valid until"]);
    expect(o.footer).toBe("ASR Media Pro · CAM Funnel Proposal for Dr Ishita Kaul");
    expect(editorialOpening(proposalSample({ kind: "invoice" })).parties).toBe("top");
  });

  it("figures and labels stay readable whatever the accent", () => {
    for (const color of ["#facc15", "#ffffff", "#000000", "#d45b43"])
      for (const style of ["editorial", "classic"] as const) {
        const p = documentPalette(color, style);
        for (const bg of ["#ffffff", p.soft, p.stone]) expect(contrastRatio(p.figure, bg)).toBeGreaterThanOrEqual(3);
        for (const bg of [p.stone, "#ffffff"]) expect(contrastRatio(p.muted, bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(p.onDark, p.dark)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(p.label, p.tint)).toBeGreaterThanOrEqual(4.5);
      }
  });
});
