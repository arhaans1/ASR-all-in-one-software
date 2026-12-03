import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CustomFieldDef } from "@asr/core";
import { fieldSections, type CustomFieldGroup } from "@asr/core/custom-field-sections";

// The contact page's custom field sections, rendered as the server sends them (no database).
const { ContactFieldSections } = await import("../src/components/contact-field-sections");

const def = (key: string, groupId: string | null, position: number, extra: Partial<CustomFieldDef> = {}): CustomFieldDef => ({
  id: key, object: "contact", key, label: key.replace(/_/g, " "), type: "text", options: [], groupId, folder: null, placeholder: null, position, isSystem: false, readOnly: false, ...extra,
});
const group = (id: string, name: string, position: number, systemKey: string | null = null): CustomFieldGroup => ({ id, object: "contact", name, position, kind: systemKey ? "system" : "user", systemKey });

const groups = [group("b", "Budget", 2), group("q", "Qualifying details", 0, "qualifying"), group("t", "Tracking details", 1, "tracking"), group("e", "Nothing here", 3)];
const defs = [
  def("amount", "b", 1),
  def("timeline", "b", 0),
  def("goal", "q", 0),
  def("first_utm_source", "t", 0, { readOnly: true, isSystem: true }),
  def("stray", null, 0),
];
const values = { amount: "5L", goal: "Whiter teeth", first_utm_source: "facebook" };
const display = { amount: "5L", timeline: "", goal: "Whiter teeth", first_utm_source: "facebook", stray: "" };
const render = (hideEmpty: boolean) =>
  renderToStaticMarkup(
    createElement(ContactFieldSections, { sections: fieldSections(defs, groups), values, display, userId: "u1", subAccountId: "s1", action: async () => undefined, defaultHideEmpty: hideEmpty }),
  );
const sectionsIn = (html: string) => [...html.matchAll(/data-section="([^"]+)"/g)].map((m) => m[1]);
const fieldsIn = (html: string) => [...html.matchAll(/data-field="([^"]+)"/g)].map((m) => m[1]);

describe("contact page sections", () => {
  it("shows one section per group in group order, then the ungrouped fields; empty groups are left out", () => {
    const html = render(false);
    expect(sectionsIn(html)).toEqual(["Qualifying details", "Tracking details", "Budget", "Ungrouped"]);
    expect(fieldsIn(html)).toEqual(["goal", "first_utm_source", "timeline", "amount", "stray"]);
    expect(html).toContain("Other details");
    expect(html).toContain("Search fields");
    expect(html).toContain("Hide empty fields");
  });

  it("read-only (tracking) fields are shown as text, not inputs; editable ones are inputs", () => {
    const html = render(false);
    expect(html).not.toContain('name="cf:first_utm_source"');
    expect(html).toMatch(/Read-only/);
    expect(html).toContain("facebook");
    expect(html).toContain('name="cf:goal"');
  });

  it("hide empty fields leaves out empty fields and sections with nothing filled in", () => {
    const html = render(true);
    expect(sectionsIn(html)).toEqual(["Qualifying details", "Tracking details", "Budget"]);
    expect(fieldsIn(html)).toEqual(["goal", "first_utm_source", "amount"]);
  });
});
