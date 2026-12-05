import { describe, expect, it } from "vitest";
import { FIELD_KIND_LABELS, NEW_FORM_SETTINGS, newField, validateSubmission, type PublicForm } from "../src";

const form = (fields: PublicForm["fields"]) => ({ id: "f", name: "Enquiry", status: "active", fields, settings: NEW_FORM_SETTINGS, customDefs: [] }) as unknown as PublicForm;

describe("Full name field", () => {
  it("is offered in the builder and fills first and last name", () => {
    expect(FIELD_KIND_LABELS.full_name).toBe("Full name");
    const r = validateSubmission(form([{ ...newField("full_name", "n"), required: true }, newField("email", "e")]), { n: "  Priya  Devi Sharma ", e: "priya@example.com" });
    expect(r.contact).toMatchObject({ first_name: "Priya", last_name: "Devi Sharma", email: "priya@example.com" });
  });

  it("a single word is just the first name", () => {
    expect(validateSubmission(form([newField("full_name", "n")]), { n: "Priya" }).contact).toEqual({ first_name: "Priya" });
  });

  it("is required like any field", () => {
    expect(() => validateSubmission(form([{ ...newField("full_name", "n"), required: true }]), { n: "" })).toThrow();
  });
});
