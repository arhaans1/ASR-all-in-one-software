import { describe, expect, it } from "vitest";
import { plural } from "../src/lib/plural";

describe("plural", () => {
  it("uses the singular only for exactly one", () => {
    expect(plural(1, "lesson")).toBe("1 lesson");
    expect(plural(0, "lesson")).toBe("0 lessons");
    expect(plural(2, "module")).toBe("2 modules");
    expect(plural(3, "person", "people")).toBe("3 people");
  });
});
