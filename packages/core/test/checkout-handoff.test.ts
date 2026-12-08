import { describe, expect, it } from "vitest";
import { HANDOFF_PARAM, handoffMatches, handoffToken, handoffTracking, verifyHandoffToken, withCheckoutHandoff } from "../src/checkout-handoff";

process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
const CONTACT = "6601bc94-1111-4222-8333-444455556666";
const PAY = "https://crm.example.com/pay/5f264d49-240d-480b-bd2a-6d5de7a09eb3";

describe("checkout hand-off", () => {
  it("signs the contact for a few hours; forged, altered or expired tokens fail", () => {
    const now = Date.now();
    const t = handoffToken(CONTACT, now);
    expect(verifyHandoffToken(t, now)).toBe(CONTACT);
    expect(verifyHandoffToken(t, now + 7 * 3600_000)).toBeNull();
    expect(verifyHandoffToken(t.replace(CONTACT, "6601bc94-1111-4222-8333-444455556667"), now)).toBeNull();
    expect(verifyHandoffToken(`${t}x`, now)).toBeNull();
    expect(verifyHandoffToken(undefined, now)).toBeNull();
  });

  it("is added only to checkout links", () => {
    const u = new URL(withCheckoutHandoff(`${PAY}?coupon=X`, CONTACT));
    expect(u.searchParams.get("coupon")).toBe("X");
    expect(verifyHandoffToken(u.searchParams.get(HANDOFF_PARAM))).toBe(CONTACT);
    expect(withCheckoutHandoff("https://lp.example.com/thank-you", CONTACT)).toBe("https://lp.example.com/thank-you");
    expect(withCheckoutHandoff(PAY, null)).toBe(PAY);
  });

  it("links the order only when the buyer is the person from the form", () => {
    const h = { email: "Priya@Example.com", phone: "+919845055555" };
    expect(handoffMatches(h, { email: "priya@example.com" })).toBe(true);
    expect(handoffMatches(h, { email: "other@example.com", phone: "98450 55555" })).toBe(true);
    expect(handoffMatches(h, { email: "other@example.com", phone: "" })).toBe(false);
  });

  it("the order keeps the funnel's tracking, with the checkout's own IP, browser, page and event id", () => {
    const funnel = { utm_source: "facebook", utm_campaign: "launch", fbclid: "Click123", fbc: "fb.1.1700000000000.Click123", fbp: "fb.1.1700000000000.123", landing_page_url: "https://lp.example.com/", initial_referrer: "direct", ip_address: "49.36.1.1", event_id: "lead-event-1" };
    const request = { utm_source: "old", visitor_id: "a680824b-0000-4000-8000-000000000000", fbp: "fb.1.1600000000000.999", ip_address: "49.36.9.9", user_agent: "UA", event_source_url: "https://crm.example.com/pay/x", event_id: "purchase-1" };
    const out = handoffTracking({ contactId: CONTACT, name: "", email: "", phone: "", tracking: funnel }, request);
    expect(out).toMatchObject({ utm_source: "facebook", utm_campaign: "launch", fbc: funnel.fbc, fbp: funnel.fbp, landing_page_url: funnel.landing_page_url, ip_address: "49.36.9.9", user_agent: "UA", event_source_url: request.event_source_url, event_id: "purchase-1" });
    expect(handoffTracking(null, request)).toBe(request);
  });
});
