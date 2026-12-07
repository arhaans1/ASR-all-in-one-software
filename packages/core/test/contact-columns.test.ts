import { describe, expect, it } from "vitest";
import {
  CONTACT_COLUMNS_MAX,
  contactCells,
  contactColumnOptions,
  contactColumnsCookie,
  DEFAULT_CONTACT_COLUMNS,
  parseContactColumns,
  serializeContactColumns,
} from "../src/contact-columns";

const options = contactColumnOptions([
  { key: "city", label: "City" },
  { key: "renewal", label: "Renewal date" },
]);

describe("contacts list columns", () => {
  it("offers the built-in columns, then each custom field", () => {
    expect(options.map((o) => o.key)).toContain("lead_score");
    expect(options.slice(-2)).toEqual([
      { key: "cf:city", label: "City" },
      { key: "cf:renewal", label: "Renewal date" },
    ]);
  });

  it("reads a saved choice: known keys once, in order, at most 12; nothing usable gives the defaults", () => {
    expect(parseContactColumns(undefined, options)).toEqual(DEFAULT_CONTACT_COLUMNS);
    expect(parseContactColumns("cf:city, phone,phone,cf:gone,owner", options)).toEqual(["cf:city", "phone", "owner"]);
    expect(parseContactColumns("nope,also-nope", options)).toEqual(DEFAULT_CONTACT_COLUMNS);
    expect(parseContactColumns("-", options)).toEqual([]);
    const all = options.map((o) => o.key).join(",");
    expect(parseContactColumns(all, options)).toHaveLength(CONTACT_COLUMNS_MAX);
  });

  it("saves a choice so it reads back the same, including no extra columns", () => {
    for (const keys of [["owner", "cf:city"], []]) expect(parseContactColumns(serializeContactColumns(keys), options)).toEqual(keys);
    expect(contactColumnsCookie("1b2c-3d")).toBe("contact_cols_1b2c-3d");
    expect(contactColumnsCookie("a;b=c")).toBe("contact_cols_abc");
  });

  it("builds each contact's cells for the chosen columns", () => {
    const contact = {
      email: "kavya@example.com",
      phone: null,
      tags: ["vip", "webinar"],
      companyName: "Kavya Foods",
      source: "Facebook ad",
      ownerUserId: "u1",
      leadScore: 42,
      dndChannels: ["email", "whatsapp"],
      emailStatus: "bounced",
      createdAt: new Date("2026-12-01T05:00:00Z"),
      updatedAt: new Date("2026-12-05T05:00:00Z"),
      customFields: { city: "Pune" },
    };
    const cells = contactCells(contact, ["cf:city", "tags", "owner", "lead_score", "dnd", "email_status", "phone", "updated", "cf:renewal"], {
      date: (d) => d.toISOString().slice(0, 10),
      owner: (id) => (id === "u1" ? "Asha Rao" : ""),
      custom: (key, value) => (value === undefined ? "" : `${key}=${String(value)}`),
    });
    expect(cells).toEqual({
      "cf:city": "city=Pune",
      tags: ["vip", "webinar"],
      owner: "Asha Rao",
      lead_score: "42",
      dnd: "Email, WhatsApp",
      email_status: "Bounced",
      phone: "",
      updated: "2026-12-05",
      "cf:renewal": "",
    });
  });
});

describe("Contacts table sort", () => {
  it("reads a saved sort, falling back to newest first", async () => {
    const { parseContactSort, serializeContactSort } = await import("../src/contact-columns");
    expect(parseContactSort("name")).toEqual({ key: "name", desc: false });
    expect(parseContactSort("-lead_score")).toEqual({ key: "lead_score", desc: true });
    expect(parseContactSort("cf:city")).toEqual({ key: "added", desc: true });
    expect(parseContactSort(undefined)).toEqual({ key: "added", desc: true });
    expect(serializeContactSort({ key: "updated", desc: true })).toBe("-updated");
  });

  it("flips the same column; a new one starts A to Z, or newest / highest first", async () => {
    const { nextContactSort } = await import("../src/contact-columns");
    expect(nextContactSort({ key: "name", desc: false }, "name")).toEqual({ key: "name", desc: true });
    expect(nextContactSort({ key: "added", desc: true }, "email")).toEqual({ key: "email", desc: false });
    expect(nextContactSort({ key: "name", desc: false }, "lead_score")).toEqual({ key: "lead_score", desc: true });
    expect(nextContactSort({ key: "added", desc: true }, "added")).toEqual({ key: "added", desc: false });
  });
});
