import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@sentry/nextjs", () => ({ startSpan: (_: unknown, fn: () => unknown) => fn(), captureException: () => {} }));

const { formText } = await import("@/lib/actions");

// Production /login had 500s from hand-built server-action calls that sent no form (or an object in its place).
describe("formText", () => {
  it("reads a text field", () => {
    const form = new FormData();
    form.set("email", "a@b.co");
    expect(formText(form, "email")).toBe("a@b.co");
    expect(formText(form, "missing")).toBe("");
  });

  it("ignores files", () => {
    const form = new FormData();
    form.set("email", new Blob(["x"]), "x.txt");
    expect(formText(form, "email")).toBe("");
  });

  it("treats a missing or wrong form as empty", () => {
    expect(formText(undefined, "email")).toBe("");
    expect(formText({} as unknown as FormData, "email")).toBe("");
    expect(formText("x" as unknown as FormData, "email")).toBe("");
  });
});
