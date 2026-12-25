import { describe, expect, it } from "vitest";
import { firstLessonToOpen } from "../src/courses";

const lesson = (id: string, open: boolean, completed: boolean) => ({ id, open, completed });

describe("firstLessonToOpen", () => {
  it("is the first open lesson that isn't completed", () => {
    expect(firstLessonToOpen([lesson("a", true, true), lesson("b", false, false), lesson("c", true, false), lesson("d", true, false)])?.id).toBe("c");
  });
  it("is the first open lesson once every open one is completed", () => {
    expect(firstLessonToOpen([lesson("a", false, true), lesson("b", true, true), lesson("c", true, true)])?.id).toBe("b");
  });
  it("is nothing without an open lesson", () => {
    expect(firstLessonToOpen([])).toBeUndefined();
    expect(firstLessonToOpen([lesson("a", false, false), lesson("b", false, true)])).toBeUndefined();
  });
});
