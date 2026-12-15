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
  def("utm_source", "t", 1, { readOnly: true, isSystem: true, label: "UTM source" }),
  def("ip_address", "t", 2, { readOnly: true, isSystem: true, label: "IP address" }),
  def("first_utm_term", "t", 3, { readOnly: true, isSystem: true }),
  def("utm_term", "t", 4, { readOnly: true, isSystem: true, label: "UTM term" }),
  def("landing_page_url", "t", 5, { readOnly: true, isSystem: true, label: "Landing page" }),
  def("session_id", "t", 6, { readOnly: true, isSystem: true, label: "Session id" }),
  def("stray", null, 0),
];
const values = { amount: "5L", goal: "Whiter teeth", first_utm_source: "facebook", utm_source: "google", ip_address: "203.0.113.9", first_utm_term: "teeth whitening", utm_term: "clinic near me", landing_page_url: "https://clinic.example/offer" };
const display = { ...values, timeline: "", stray: "", session_id: "" };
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
    // Tracking details: the touch cards, then the raw values they don't already show (first and latest side by side),
    // then the other filled-in fields; the landing page is in the First touch card only.
    expect(fieldsIn(html)).toEqual(["goal", "utm_term", "ip_address", "timeline", "amount", "stray"]);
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

  it("tracking details show each value once: touch cards, then the other raw values first and latest side by side", () => {
    const html = render(false);
    const row = /<div[^>]*data-field="utm_term"[^>]*>(.*?)<\/div>/.exec(html)![1]!;
    expect([...row.matchAll(/data-value="?[^>]*>(.*?)<\/span>/g)].map((m) => m[1])).toEqual(["teeth whitening", "clinic near me"]);
    expect(row).toContain("UTM term");
    // utm_source is in the cards ("facebook", "google"), so it isn't a raw row too; the landing page shows once.
    expect(html).not.toContain('data-field="utm_source"');
    expect(html).not.toContain('data-field="landing_page_url"');
    expect(html).not.toContain('data-field="session_id"');
    expect(html).toContain("First touch");
    expect(html).toContain("Latest touch");
    expect(html).not.toContain('data-field="first_utm_source"');
  });

  it("hide empty fields leaves out empty fields and sections with nothing filled in", () => {
    const html = render(true);
    expect(sectionsIn(html)).toEqual(["Qualifying details", "Tracking details", "Budget"]);
    expect(fieldsIn(html)).toEqual(["goal", "utm_term", "ip_address", "amount"]);
  });
});
