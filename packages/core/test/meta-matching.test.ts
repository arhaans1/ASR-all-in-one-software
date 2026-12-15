import { randomBytes, randomUUID, createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { browserMatchingFrom, verifyVisitorKey, visitorKey } from "../src/meta-browser";
import { buildUserData, countryFromPhone } from "../src/meta-capi";
import { relayEventTime } from "../src/meta-events";

// Tracking audit P1: the country from the phone, the browser's advanced matching and the visitor key.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const sha = (v: string) => createHash("sha256").update(v).digest("hex");

describe("country for the Conversions API", () => {
  it("comes from the phone's calling code when no country is given (+91 is India); a given country wins", () => {
    expect(countryFromPhone("919876543210")).toBe("in");
    expect(countryFromPhone("971501234567")).toBe("ae");
    expect(countryFromPhone("442079460958")).toBe("gb");
    expect(countryFromPhone("16505551212")).toBeNull(); // +1: the US or Canada
    expect(countryFromPhone("12")).toBeNull();
    expect(buildUserData({ phone: "98765 43210" }).userData.country).toBe(sha("in"));
    expect(buildUserData({ phone: "+44 20 7946 0958" }).userData.country).toBe(sha("gb"));
    expect(buildUserData({ phone: "+44 20 7946 0958", country: "India" }).userData.country).toBe(sha("in"));
    expect(buildUserData({ phone: sha("919876543210") }).userData.country).toBeUndefined(); // already hashed: unknown
    expect(buildUserData({ email: "a@b.co" }).matchKeys).toEqual(["em"]);
  });
});

describe("visitor key", () => {
  it("names the account and contact, signed; forged, changed or expired keys are refused", () => {
    const sub = randomUUID();
    const c = randomUUID();
    const k = visitorKey(c, sub);
    expect(verifyVisitorKey(k)).toEqual({ subAccountId: sub, contactId: c });
    expect(verifyVisitorKey(k.replace(c, randomUUID()))).toBeNull();
    expect(verifyVisitorKey(`${k}x`)).toBeNull();
    expect(verifyVisitorKey(k, Date.now() + 91 * 86_400_000)).toBeNull();
    expect(verifyVisitorKey(123)).toBeNull();
    expect(k).not.toMatch(/@/);
  });
});

describe("advanced matching for the browser", () => {
  it("is the server's user_data hashes, one each; never IP, browser, fbc or fbp", () => {
    const c = randomUUID();
    const { userData } = buildUserData({ email: ["A@x.com", "b@x.com"], phone: "9876543210", firstName: "Riya", externalId: c, ip: "203.0.113.9", userAgent: "UA", fbp: "fb.1.1764579600000.1234567890" });
    expect(browserMatchingFrom(userData)).toEqual({ em: sha("a@x.com"), ph: sha("919876543210"), fn: sha("riya"), country: sha("in"), external_id: sha(c) });
  });
});

describe("relayed event time", () => {
  it("is when the browser fired it, within the last 10 minutes; else now", () => {
    const now = new Date("2026-12-15T10:00:00Z");
    expect(relayEventTime(now.getTime() - 120_000, now).getTime()).toBe(now.getTime() - 120_000);
    expect(relayEventTime(String(now.getTime() - 5_000), now).getTime()).toBe(now.getTime() - 5_000);
    expect(relayEventTime(now.getTime() + 30_000, now)).toEqual(now); // a fast clock: now
    for (const bad of [now.getTime() - 3_600_000, now.getTime() + 3_600_000, "soon", null, undefined, NaN]) expect(relayEventTime(bad, now)).toEqual(now);
  });
});

describe("event match quality hints", () => {
  it("say what's missing; a Meta-ad contact without fbc gets a note in the log", async () => {
    const { metaMatchHints, missingAdClickNote, cameFromMetaAd } = await import("../src/meta-events");
    const all = ["client_ip_address", "client_user_agent", "country", "ct", "em", "external_id", "fbc", "fbp", "fn", "ln", "ph", "st", "zp"];
    expect(metaMatchHints(all)).toEqual([]);
    const hints = metaMatchHints(["client_ip_address", "client_user_agent", "em", "external_id", "fbp", "fn"], { fromMetaAd: true });
    expect(hints.join(" ")).toMatch(/No fbc although they came from a Meta ad/);
    expect(hints.join(" ")).toMatch(/No phone/);
    expect(hints.join(" ")).toMatch(/full name/);
    expect(hints.join(" ")).toMatch(/city, state or PIN code/);
    expect(cameFromMetaAd({ first_utm_source: "facebook" })).toBe(true);
    expect(cameFromMetaAd({ utm_source: "ig" })).toBe(true);
    expect(cameFromMetaAd({ site_source_name: "fb" })).toBe(true);
    expect(cameFromMetaAd({ first_utm_source: "google" })).toBe(false);
    expect(missingAdClickNote({ first_utm_source: "facebook" }, ["em"])).toMatch(/without fbc/);
    expect(missingAdClickNote({ first_utm_source: "facebook" }, ["em", "fbc"])).toBeNull();
    expect(missingAdClickNote({ first_utm_source: "google" }, ["em"])).toBeNull();
  });
});
