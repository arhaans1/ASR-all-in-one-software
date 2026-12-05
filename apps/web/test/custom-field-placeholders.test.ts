import { describe, expect, it } from "vitest";
import { isPlaceholderLabel } from "../src/components/custom-field-input";

describe("custom fields from funnel templates", () => {
  it("treats an unwritten template question ([…]) as a placeholder, and real labels as fields", () => {
    expect(isPlaceholderLabel("[Assessment question 1]")).toBe(true);
    expect(isPlaceholderLabel(" [Answer A] ")).toBe(true);
    expect(isPlaceholderLabel("How did you hear about us?")).toBe(false);
    expect(isPlaceholderLabel("Budget [₹]")).toBe(false);
  });
});
