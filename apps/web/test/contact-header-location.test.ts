import { describe, expect, it } from "vitest";
import { contactHeaderLocation } from "../src/app/s/[subAccountId]/contacts/[contactId]/header-location";

const field = (key: string, label: string, extra: { readOnly?: boolean; isSystem?: boolean } = {}) => ({ key, label, ...extra });

describe("contactHeaderLocation", () => {
  it("shows nothing when the contact gave no city (no time zone, IP or tracking guess)", () => {
    expect(contactHeaderLocation({}, [])).toBeNull();
    expect(contactHeaderLocation({ ip_address: "203.0.113.9", utm_source: "google" }, [field("ip_address", "IP address", { readOnly: true, isSystem: true })])).toBeNull();
  });
  it("uses a city or town field the contact filled in", () => {
    expect(contactHeaderLocation({ city: " Pune " }, [field("city", "City")])).toBe("Pune");
    expect(contactHeaderLocation({ town: "Kochi" }, [field("town", "Town")])).toBe("Kochi");
  });
  it("uses a form answer saved in a field labelled as a city question", () => {
    expect(contactHeaderLocation({ which_city_are_you_in: "Jaipur" }, [field("which_city_are_you_in", "Which city are you in?")])).toBe("Jaipur");
    expect(contactHeaderLocation({ your_city_2: "Surat" }, [field("your_city_2", "Your city")])).toBe("Surat");
  });
  it("ignores empty values, unrelated fields and read-only system fields", () => {
    expect(contactHeaderLocation({ city: "  " }, [field("city", "City")])).toBeNull();
    expect(contactHeaderLocation({ city_of_birth_notes: "x", ethnicity: "y" }, [field("city_of_birth_notes", "Notes about the city of birth"), field("ethnicity", "Ethnicity")])).toBeNull();
    expect(contactHeaderLocation({ city: "Kolkata" }, [field("city", "City", { readOnly: true, isSystem: true })])).toBeNull();
    expect(contactHeaderLocation({ city: "Delhi" }, [])).toBeNull();
  });
});
