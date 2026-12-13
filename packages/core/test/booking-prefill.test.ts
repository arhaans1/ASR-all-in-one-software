import { describe, expect, it } from "vitest";
import { bookingLinkFor, bookingPrefill } from "../src/booking-prefill";
import { contactBookingDetails, shareLinksForContact, type ShareLink } from "../src/share-links";

const questions = [
  { id: "q1", label: "Company name", kind: "text" as const, options: [] },
  { id: "q2", label: "What's your budget?", kind: "choice" as const, options: ["Under 10k", "10k+"] },
  { id: "q3", label: "Tell us more", kind: "long" as const, options: [] },
];

describe("bookingPrefill", () => {
  it("reads name, email, phone and questions by id or input name", () => {
    const p = bookingPrefill("?name=Asha%20Rao&email=Asha@Example.com&phone=%2B91%2098765%2043210&company_name=Acme&whats_your_budget=10K%2B&q3=Hello", questions);
    expect(p).toEqual({
      name: "Asha Rao",
      email: "asha@example.com",
      phone: "+91 98765 43210",
      answers: { q1: "Acme", q2: "10k+", q3: "Hello" },
    });
  });

  it("joins first and last name, and takes full_name", () => {
    expect(bookingPrefill("first_name=Asha&last_name=Rao").name).toBe("Asha Rao");
    expect(bookingPrefill("full_name=Asha+Rao").name).toBe("Asha Rao");
  });

  it("puts back a + that arrived as a space", () => {
    expect(bookingPrefill("phone=+919876543210").phone).toBe("+919876543210");
  });

  it("leaves out implausible values and unfilled merge tags", () => {
    const p = bookingPrefill("name={{contact.name}}&email=not-an-email&phone=call%20me&whats_your_budget=Lots", questions);
    expect(p).toEqual({ name: "", email: "", phone: "", answers: {} });
    expect(bookingPrefill("email=%7B%7Bcontact.email%7D%7D").email).toBe("");
  });

  it("caps long values", () => {
    const p = bookingPrefill(`q1=${"a".repeat(900)}&q3=${"b".repeat(3000)}`, questions);
    expect(p.answers.q1).toHaveLength(500);
    expect(p.answers.q3).toHaveLength(2000);
  });
});

describe("bookingLinkFor", () => {
  it("adds the details it has and round-trips through bookingPrefill", () => {
    const url = bookingLinkFor("/book/abc", { name: "Asha Rao", email: "asha@example.com", phone: "+91 98765 43210" });
    expect(url).toBe("/book/abc?name=Asha+Rao&email=asha%40example.com&phone=%2B91+98765+43210");
    const p = bookingPrefill(url.split("?")[1]!);
    expect([p.name, p.email, p.phone]).toEqual(["Asha Rao", "asha@example.com", "+91 98765 43210"]);
  });

  it("keeps an existing query and leaves the link alone without details", () => {
    expect(bookingLinkFor("/book/abc?embed=1", { email: "a@b.co" })).toBe("/book/abc?embed=1&email=a%40b.co");
    expect(bookingLinkFor("/book/abc", { name: " ", email: null })).toBe("/book/abc");
  });
});

describe("contactBookingDetails", () => {
  it("drops fallback names and WhatsApp groups", () => {
    expect(contactBookingDetails({ name: "Unknown", email: null, phone: "+911234567890" })).toEqual({ name: null, email: null, phone: "+911234567890" });
    expect(contactBookingDetails({ name: "a@b.co", email: "a@b.co" })).toEqual({ name: null, email: "a@b.co", phone: null });
    expect(contactBookingDetails({ name: "Asha", phone: "+911234567890", waGroupJid: "123@g.us" })).toBeNull();
    expect(contactBookingDetails({ name: "Unknown" })).toBeNull();
  });

  it("fills in only calendar links", () => {
    const links: ShareLink[] = [
      { kind: "calendar", id: "c", name: "Call", path: "/book/c" },
      { kind: "form", id: "f", name: "Form", path: "/f/f" },
    ];
    const out = shareLinksForContact(links, "contact-1", { name: "Asha", email: "a@b.co" });
    expect(out.map((l) => l.path)).toEqual(["/book/c?name=Asha&email=a%40b.co", "/f/f"]);
    expect(shareLinksForContact(links, "contact-1").map((l) => l.path)).toEqual(["/book/c", "/f/f"]);
  });
});
