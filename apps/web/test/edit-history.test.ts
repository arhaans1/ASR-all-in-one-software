import { describe, expect, it } from "vitest";
import { changeKey, emptyHistory, HISTORY_LIMIT, isTextTarget, MERGE_MS, recordChange, redoStep, undoStep } from "@/lib/edit-history";

describe("edit history", () => {
  it("undoes and redoes in order, and a new change clears redo", () => {
    let h = emptyHistory<number>();
    h = recordChange(h, 1, null, 0);
    h = recordChange(h, 2, null, 10);
    const u1 = undoStep(h, 3)!;
    expect(u1.value).toBe(2);
    const u2 = undoStep(u1.history, u1.value)!;
    expect(u2.value).toBe(1);
    expect(undoStep(u2.history, u2.value)).toBeNull();
    const r = redoStep(u2.history, u2.value)!;
    expect(r.value).toBe(2);
    const after = recordChange(r.history, 2, null, 50);
    expect(redoStep(after, 9)).toBeNull();
    expect(after.past).toEqual([1, 2]);
  });

  it("merges changes to the same field within the merge window only", () => {
    let h = emptyHistory<string>();
    h = recordChange(h, "", "sections:a:heading", 0);
    h = recordChange(h, "H", "sections:a:heading", 200);
    h = recordChange(h, "He", "sections:a:heading", 400);
    expect(h.past).toEqual([""]);
    h = recordChange(h, "Hel", "sections:a:body", 500);
    expect(h.past).toEqual(["", "Hel"]);
    h = recordChange(h, "Hell", "sections:a:body", 500 + MERGE_MS + 1);
    expect(h.past).toEqual(["", "Hel", "Hell"]);
    // After an undo the next change is a step of its own.
    const u = undoStep(h, "Hello")!;
    expect(recordChange(u.history, "Hell", "sections:a:body", 500 + MERGE_MS + 2).past).toHaveLength(3);
  });

  it("keeps at most HISTORY_LIMIT steps", () => {
    let h = emptyHistory<number>();
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) h = recordChange(h, i, null, i);
    expect(h.past).toHaveLength(HISTORY_LIMIT);
    expect(h.past[0]).toBe(5);
  });

  it("names the one field a change touched", () => {
    const s1 = { id: "a", type: "hero", heading: "Hi", body: "x" };
    const s2 = { id: "b", type: "text", heading: "Yo" };
    const theme = { primaryColor: "#000", font: "sans" };
    const page = { sections: [s1, s2], theme, seo: { title: "" } };
    expect(changeKey(page, { ...page, sections: [{ ...s1, heading: "Hello" }, s2] })).toBe("sections:a:heading");
    expect(changeKey(page, { ...page, theme: { ...theme, primaryColor: "#111" } })).toBe("theme.primaryColor");
    // Structural or several-field changes never merge.
    expect(changeKey(page, { ...page, sections: [s2, s1] })).toBeNull();
    expect(changeKey(page, { ...page, sections: [s1] })).toBeNull();
    expect(changeKey(page, { ...page, sections: [{ ...s1, heading: "A", body: "B" }, s2] })).toBeNull();
    expect(changeKey(page, { ...page, sections: [{ ...s1, heading: "A" }, { ...s2, heading: "B" }] })).toBeNull();
    expect(changeKey(page, { ...page, theme: { ...theme, primaryColor: "#1", font: "serif" } })).toBeNull();
    expect(changeKey(page, page)).toBeNull();
  });

  it("leaves key presses in text boxes alone", () => {
    expect(isTextTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
    expect(isTextTarget({ tagName: "DIV", isContentEditable: true } as unknown as EventTarget)).toBe(true);
    expect(isTextTarget({ tagName: "DIV", isContentEditable: false } as unknown as EventTarget)).toBe(false);
    expect(isTextTarget(null)).toBe(false);
  });
});
