import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { carriedMetaIds, COOKIE, visitTracking } from "../src/tracking";
import { hasPersonalParams } from "../src/public-cache";
import { contactLinkFillsDetails, contactLinkToken, CONTACT_LINK_PREFILL_HOURS } from "../src/contact-links";
import { fetchKnownContact, knownContactParams } from "../src/known-contact";
import { VSL_PASS_COOKIE, VSL_PASS_DAYS, VSL_THANK_YOU_COOKIE, verifyVslPass, vslPassCookie, vslPassValue } from "../src/paid-vsl";

// What travels with the buyer after paying (docs/PAYMENTS.md "After paying: the next step"): Meta's ids onto the next
// domain, the contact link's prefill window, the known contact for forms, and the Paid VSL watch pass (never cached).
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const NOW = 1_800_000_000_000;
const FBC = "fb.1.1700000000000.IwAR123";
const FBP = "fb.1.1700000000000.987654321";
const jar = (c: Record<string, string>) => (name: string) => c[name];

describe("Meta's ids carried to the next domain", () => {
  it("reads valid asr_fbc / asr_fbp only", () => {
    expect(carriedMetaIds(`https://lp.test/watch?asr_fbc=${FBC}&asr_fbp=${FBP}`)).toEqual({ fbc: FBC, fbp: FBP });
    expect(carriedMetaIds("https://lp.test/watch?asr_fbc=nope&asr_fbp=fb.x")).toEqual({ fbc: null, fbp: null });
    expect(carriedMetaIds("not a url")).toEqual({ fbc: null, fbp: null });
  });

  it("the tracker keeps them as this domain's _fbc / _fbp when it has none", () => {
    const { set } = visitTracking({ url: `https://lp.test/watch?asr_fbc=${FBC}&asr_fbp=${FBP}`, cookie: jar({}), host: "lp.test", nowMs: NOW, rand: () => "1234567890", id: () => randomUUID() });
    expect(set.find((c) => c.name === COOKIE.fbc)?.value).toBe(FBC);
    expect(set.find((c) => c.name === COOKIE.fbp)?.value).toBe(FBP);
  });

  it("a domain's own ids win", () => {
    const own = { [COOKIE.fbc]: "fb.1.1690000000000.Own", [COOKIE.fbp]: "fb.1.1690000000000.111" };
    const { set } = visitTracking({ url: `https://lp.test/watch?asr_fbc=${FBC}&asr_fbp=${FBP}`, cookie: jar(own), host: "lp.test", nowMs: NOW, rand: () => "1234567890", id: () => randomUUID() });
    expect(set.some((c) => c.name === COOKIE.fbc || c.name === COOKIE.fbp)).toBe(false);
  });
});

describe("the edge cache", () => {
  it("skips pages opened with a watch pass or the after-payment cookie", () => {
    const q = new URLSearchParams();
    expect(hasPersonalParams(q)).toBe(false);
    expect(hasPersonalParams(q, { has: (n) => n === VSL_PASS_COOKIE })).toBe(true);
    expect(hasPersonalParams(q, { has: (n) => n === VSL_THANK_YOU_COOKIE })).toBe(true);
    expect(hasPersonalParams(q, { has: () => false })).toBe(false);
    expect(hasPersonalParams(new URLSearchParams("v=abc"))).toBe(true);
  });
});

describe("the contact link fills in email and phone only while fresh", () => {
  const sub = randomUUID();
  const contact = randomUUID();
  it(`for ${CONTACT_LINK_PREFILL_HOURS} hours after it was made (the name for its whole life)`, () => {
    const token = contactLinkToken(contact, sub, NOW);
    expect(contactLinkFillsDetails(token, NOW)).toBe(true);
    expect(contactLinkFillsDetails(token, NOW + 47 * 3_600_000)).toBe(true);
    expect(contactLinkFillsDetails(token, NOW + 49 * 3_600_000)).toBe(false);
    expect(contactLinkFillsDetails(`${token}x`, NOW)).toBe(false);
    expect(contactLinkFillsDetails(null, NOW)).toBe(false);
  });
});

describe("the known contact on the next page's forms", () => {
  it("becomes the link parameters forms and booking forms fill from", () => {
    const q = knownContactParams({ firstName: " Asha ", lastName: "Rao", email: "asha@example.com", phone: "+919800000000" });
    expect(Object.fromEntries(q)).toEqual({ first_name: "Asha", last_name: "Rao", name: "Asha Rao", email: "asha@example.com", phone: "+919800000000" });
    expect(Object.fromEntries(knownContactParams({ firstName: "Asha", lastName: "", email: "", phone: "" }))).toEqual({ first_name: "Asha", name: "Asha" });
  });

  it("is asked from the same origin, and nothing when the link isn't valid", async () => {
    const calls: string[] = [];
    const ok = (async (url: string) => (calls.push(url), new Response(JSON.stringify({ known: true, firstName: "Asha", lastName: "", email: "a@x.in", phone: "" })))) as unknown as typeof fetch;
    expect(await fetchKnownContact("tok.en", ok)).toEqual({ firstName: "Asha", lastName: "", email: "a@x.in", phone: "" });
    expect(calls[0]).toBe("/api/forms/contact-link?t=tok.en&fill=1");
    const unknown = (async () => new Response(JSON.stringify({ known: false }))) as unknown as typeof fetch;
    expect(await fetchKnownContact("tok.en", unknown)).toBeNull();
    const down = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
    expect(await fetchKnownContact("tok.en", down)).toBeNull();
  });
});

describe("the Paid VSL watch pass", () => {
  const page = randomUUID();
  const contact = randomUUID();
  it("names the contact for its own host and page, until it expires", () => {
    const pass = vslPassValue("lp.test", page, contact, NOW);
    expect(verifyVslPass(pass, "lp.test", page, NOW)).toBe(contact);
    expect(verifyVslPass(pass, "LP.test", page, NOW)).toBe(contact);
    expect(verifyVslPass(pass, "other.test", page, NOW)).toBeNull();
    expect(verifyVslPass(pass, "lp.test", randomUUID(), NOW)).toBeNull();
    expect(verifyVslPass(pass, "lp.test", page, NOW + (VSL_PASS_DAYS + 1) * 86_400_000)).toBeNull();
    expect(verifyVslPass(pass.replace(contact, randomUUID()), "lp.test", page, NOW)).toBeNull();
    expect(verifyVslPass("garbage", "lp.test", page, NOW)).toBeNull();
  });

  it("is a host-only, httpOnly, Secure, SameSite=Lax cookie on the page's path", () => {
    expect(vslPassCookie("lp.test", page, contact, "/watch", NOW)).toMatchObject({ name: VSL_PASS_COOKIE, path: "/watch", httpOnly: true, secure: true, sameSite: "lax", maxAge: VSL_PASS_DAYS * 86_400 });
    expect(vslPassCookie("lp.test", page, contact, "/watch", NOW)).not.toHaveProperty("domain");
  });
});

describe("the cache's personal cookies", () => {
  it("are the watch pass and the after-payment reference", async () => {
    const { PERSONAL_COOKIES } = await import("../src/public-cache");
    expect([...PERSONAL_COOKIES]).toEqual([VSL_PASS_COOKIE, VSL_THANK_YOU_COOKIE]);
  });
});
