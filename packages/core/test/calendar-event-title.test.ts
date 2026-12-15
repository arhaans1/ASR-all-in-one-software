import { describe, expect, it } from "vitest";
import { eventTitle } from "../src/calendar-event-title";

const meera = { calendar_name: "Consult", contact_name: "Meera Iyer", contact_first_name: "Meera", contact_last_name: "Iyer", contact_email: "meera@example.com", contact_phone: "+919800000001" };

describe("event title", () => {
  it("defaults to calendar name and contact", () => {
    expect(eventTitle(meera)).toBe("Consult: Meera Iyer");
    expect(eventTitle({ ...meera, event_title: "  " })).toBe("Consult: Meera Iyer");
    expect(eventTitle({ ...meera, contact_name: null })).toBe("Consult: meera@example.com");
    expect(eventTitle({ calendar_name: "Consult", contact_name: null, contact_email: null, contact_phone: null })).toBe("Consult");
  });

  it("fills the fields and drops empty ones with their separators", () => {
    expect(eventTitle({ ...meera, event_title: "{{contact.first_name}} <> Asha ({{ calendar.name }})" })).toBe("Meera <> Asha (Consult)");
    expect(eventTitle({ ...meera, event_title: "{{contact.name}} - {{contact.phone}} | {{contact.email}}" })).toBe("Meera Iyer - +919800000001 | meera@example.com");
    expect(eventTitle({ ...meera, contact_phone: null, event_title: "Call - {{contact.phone}}" })).toBe("Call");
    expect(eventTitle({ ...meera, contact_last_name: null, event_title: "{{contact.last_name}}: Strategy call" })).toBe("Strategy call");
    expect(eventTitle({ ...meera, event_title: "Call ({{contact.unknown}}) {{CONTACT.FIRST_NAME}}" })).toBe("Call Meera");
    // Nothing left: the default.
    expect(eventTitle({ ...meera, contact_phone: null, event_title: "{{contact.phone}}" })).toBe("Consult: Meera Iyer");
    expect(eventTitle({ ...meera, event_title: `${"x".repeat(190)} {{contact.name}}` })).toHaveLength(200);
  });
});
