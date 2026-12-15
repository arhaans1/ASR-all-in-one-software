import { describe, expect, it } from "vitest";
import {
  buildFbc,
  buildFbp,
  captureRequestTracking,
  cleanTracking,
  COOKIE,
  PAGE_VISIT_COOKIE,
  decodeFields,
  decodeState,
  encodeFields,
  encodeState,
  fbcClickId,
  fillFromBrowser,
  injectTrackerIntoHtml,
  isValidFbc,
  isValidFbp,
  isValidIp,
  isValidValue,
  mergeTracking,
  nextFbc,
  PAGE_KEYS,
  parseTouch,
  requestIp,
  sanitizeIncoming,
  shouldTrack,
  stateCookieFor,
  STATE_MAX_BYTES,
  trackerCode,
  trackerScript,
  trackingToFields,
  visitTracking,
  type TrackingState,
} from "../src/tracking";
import { TOUCH_KEYS, TRACKING_FIELDS, TRACKING_KEYS } from "../src/tracking-fields";

const NOW = Date.parse("2026-12-03T10:00:00Z");
const headers = (h: Record<string, string>) => new Headers(h);
const jar = (c: Record<string, string>) => (name: string) => c[name];
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

describe("tracking fields catalog", () => {
  it("has the brief's keys exactly: 17 touch keys, their first_ copies, Meta ids, page/visit and event id", () => {
    expect(TOUCH_KEYS).toEqual(["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id", "utm_campaign_id", "utm_adset", "utm_adset_id", "utm_ad", "utm_ad_id", "placement", "site_source_name", "device", "fbclid", "gclid", "msclkid"]);
    expect(TRACKING_KEYS).toHaveLength(45);
    expect(new Set(TRACKING_KEYS).size).toBe(45);
    for (const k of TOUCH_KEYS) expect(TRACKING_KEYS).toContain(`first_${k}`);
    for (const k of ["fbc", "fbp", "landing_page_url", "event_source_url", "initial_referrer", "visitor_id", "session_id", "user_agent", "ip_address", "event_id"]) expect(TRACKING_KEYS).toContain(k);
    expect(TRACKING_FIELDS.filter((f) => f.type === "url").map((f) => f.key)).toEqual(["landing_page_url", "event_source_url", "initial_referrer"]);
    expect(TRACKING_FIELDS.find((f) => f.key === "first_fbclid")!.label).toBe("First Facebook click id (fbclid)");
  });
});

describe("parseTouch", () => {
  const cases: [string, string, Record<string, string> | null][] = [
    ["a full ad click", "https://x.in/p?utm_source=fb&utm_medium=paid&utm_campaign=Diwali%20Sale&fbclid=IwAR2xYz_AbC-123", { utm_source: "fb", utm_medium: "paid", utm_campaign: "Diwali Sale", fbclid: "IwAR2xYz_AbC-123" }],
    ["no ad parameters (direct visit)", "https://x.in/p?ref=home", null],
    ["unrendered merge tags are rejected", "https://x.in/p?utm_campaign={{campaign.name}}&utm_source=fb", { utm_source: "fb" }],
    ["half a merge tag too", "https://x.in/p?utm_ad=x}}&utm_adset=%7B%7Badset.name", null],
    ["empty, undefined and null values", "https://x.in/p?utm_source=&utm_medium=undefined&utm_campaign=null&utm_term=%20%20", null],
    ["huge values are dropped, not cut", `https://x.in/p?utm_content=${"a".repeat(301)}&utm_term=ok`, { utm_term: "ok" }],
    ["values are trimmed", "https://x.in/p?placement=%20Feed%20&device=m", { placement: "Feed", device: "m" }],
    ["click ids keep their case", "https://x.in/p?fbclid=AbCdEf&gclid=Cj0KCQ&msclkid=XyZ", { fbclid: "AbCdEf", gclid: "Cj0KCQ", msclkid: "XyZ" }],
    ["control characters are junk", "https://x.in/p?utm_source=a%0Ab", null],
    ["a broken address", "not a url", null],
    // Meta's own parameter names and any letter case (the audit's P0: campaign / ad set / ad ids were dropped).
    ["Meta's names for the ids", "https://x.in/p?campaign_id=120211&adset_id=120222&ad_id=120233&site_source_name=ig", { utm_campaign_id: "120211", utm_adset_id: "120222", utm_ad_id: "120233", site_source_name: "ig" }],
    ["Meta's names for the names", "https://x.in/p?campaign_name=Diwali&adset_name=Women%2025-40&ad_name=Reel%201", { utm_campaign: "Diwali", utm_adset: "Women 25-40", utm_ad: "Reel 1" }],
    ["our key beats Meta's name", "https://x.in/p?utm_campaign=Ours&campaign_name=Theirs&utm_campaign_id=1&campaign_id=2", { utm_campaign: "Ours", utm_campaign_id: "1" }],
    ["names in any case; values keep theirs", "https://x.in/p?UTM_Source=Google&Utm_Campaign=Brand&GCLID=Cj0KCQ", { utm_source: "Google", utm_campaign: "Brand", gclid: "Cj0KCQ" }],
    ["an unrendered Meta macro is still junk", "https://x.in/p?ad_id={{ad.id}}&site_source_name={{site_source_name}}", null],
    [
      "a Facebook ad with only the standard five: ad set and ad from utm_term / utm_content",
      "https://x.in/p?utm_source=facebook&utm_medium=paid_social&utm_campaign=Diwali&utm_content=Reel%201&utm_term=Women%2025-40",
      { utm_source: "facebook", utm_medium: "paid_social", utm_campaign: "Diwali", utm_content: "Reel 1", utm_term: "Women 25-40", utm_adset: "Women 25-40", utm_ad: "Reel 1" },
    ],
    ["Instagram too, and an explicit ad set wins", "https://x.in/p?utm_source=ig&utm_term=t&utm_content=c&utm_adset=Real", { utm_source: "ig", utm_term: "t", utm_content: "c", utm_adset: "Real", utm_ad: "c" }],
    ["Meta's site source marks it as Meta", "https://x.in/p?utm_source=meta_ads&utm_term=t&site_source_name=fb", { utm_source: "meta_ads", utm_term: "t", utm_adset: "t", site_source_name: "fb" }],
    ["not for Google", "https://x.in/p?utm_source=google&utm_term=shoes&utm_content=ad1", { utm_source: "google", utm_term: "shoes", utm_content: "ad1" }],
    ["not for a source that only starts with the letters", "https://x.in/p?utm_source=fbrandom&utm_term=t", { utm_source: "fbrandom", utm_term: "t" }],
  ];
  it.each(cases)("%s", (_name, url, want) => {
    expect(parseTouch(url)).toEqual(want);
  });

  it("isValidValue follows the same rules", () => {
    expect(isValidValue("fb")).toBe(true);
    expect(isValidValue("{{x}}")).toBe(false);
    expect(isValidValue("NULL")).toBe(false);
    expect(isValidValue(42)).toBe(false);
    expect(isValidValue("x".repeat(300))).toBe(true);
    expect(isValidValue("x".repeat(301))).toBe(false);
  });
});

describe("Meta fbc and fbp", () => {
  it("builds and validates fbc without changing the fbclid's case", () => {
    const fbc = buildFbc("IwAR2xYz_AbC", NOW);
    expect(fbc).toBe(`fb.1.${NOW}.IwAR2xYz_AbC`);
    expect(isValidFbc(fbc)).toBe(true);
    expect(fbcClickId(fbc)).toBe("IwAR2xYz_AbC");
    // Set by the Pixel itself (subdomain index 0-2).
    expect(isValidFbc(`fb.0.${NOW}.abc`)).toBe(true);
    expect(isValidFbc(`fb.2.${NOW}.abc`)).toBe(true);
    expect(isValidFbc(`fb.3.${NOW}.abc`)).toBe(false);
    expect(isValidFbc("fb.1.123.abc")).toBe(false);
    expect(isValidFbc(`fb.1.${NOW}.a b`)).toBe(false);
  });

  it("builds and validates fbp", () => {
    const fbp = buildFbp(NOW, "1234567890");
    expect(fbp).toBe(`fb.1.${NOW}.1234567890`);
    expect(isValidFbp(fbp)).toBe(true);
    expect(isValidFbp(`fb.1.${NOW}.abc`)).toBe(false);
    expect(isValidFbp("fbp")).toBe(false);
  });

  it("makes a new fbc only for a new or different fbclid, never regenerates an unchanged one", () => {
    const old = `fb.1.${NOW - 86_400_000}.AbC`;
    expect(nextFbc(undefined, "AbC", NOW)).toBe(`fb.1.${NOW}.AbC`);
    expect(nextFbc(old, "AbC", NOW)).toBe(old);
    expect(nextFbc(old, "abc", NOW)).toBe(`fb.1.${NOW}.abc`); // case matters
    expect(nextFbc(old, undefined, NOW)).toBe(old);
    expect(nextFbc("garbage", undefined, NOW)).toBeNull();
    expect(nextFbc("garbage", "New1", NOW)).toBe(`fb.1.${NOW}.New1`);
  });
});

describe("mergeTracking: atomic latest touch, write-once first touch", () => {
  const ad1 = { utm_source: "fb", utm_campaign: "diwali", utm_term: "teeth" };
  const ad2 = { utm_source: "google", utm_campaign: "brand" };

  it("the first ad visit is both first and latest touch; landing page and referrer are kept once", () => {
    const s = mergeTracking(null, { touch: ad1, url: "https://x.in/p?utm_source=fb", referrer: "https://www.facebook.com/", host: "x.in" });
    expect(s).toEqual({ f: ad1, l: ad1, lp: "https://x.in/p?utm_source=fb", ir: "https://www.facebook.com/" });
  });

  it("another ad replaces the whole latest touch (no mixing) and leaves the first touch alone", () => {
    const s1 = mergeTracking(null, { touch: ad1, url: "https://x.in/a", referrer: "https://www.facebook.com/", host: "x.in" });
    const s2 = mergeTracking(s1, { touch: ad2, url: "https://x.in/b", referrer: "https://www.google.com/", host: "x.in" });
    expect(s2.l).toEqual(ad2); // utm_term from the first ad isn't carried over
    expect(s2.f).toEqual(ad1);
    expect(s2.lp).toBe("https://x.in/a");
    expect(s2.ir).toBe("https://www.facebook.com/");
  });

  it("a direct visit changes nothing (same object back)", () => {
    const s1 = mergeTracking(null, { touch: ad1, url: "https://x.in/a", host: "x.in" });
    expect(mergeTracking(s1, { touch: null, url: "https://x.in/c", referrer: "https://x.in/a", host: "x.in" })).toBe(s1);
    expect(mergeTracking(s1, { touch: { ...ad1 }, url: "https://x.in/c", host: "x.in" })).toBe(s1);
  });

  it("a visit with only the same click id keeps the latest touch's UTMs; a new click id replaces it", () => {
    const ad = { utm_source: "facebook", utm_campaign: "Diwali", utm_adset: "Chennai 25-45", utm_ad: "Video 1", fbclid: "Click1" };
    const s1 = mergeTracking(null, { touch: ad, url: "https://x.in/a", host: "x.in" });
    expect(mergeTracking(s1, { touch: { fbclid: "Click1" }, url: "https://x.in/a", host: "x.in" })).toBe(s1);
    expect(mergeTracking(s1, { touch: { fbclid: "Click1", device: "mobile" }, url: "https://x.in/a", host: "x.in" })).toBe(s1);
    expect(mergeTracking(s1, { touch: { fbclid: "Click2" }, url: "https://x.in/a", host: "x.in" }).l).toEqual({ fbclid: "Click2" });
    expect(mergeTracking(s1, { touch: { fbclid: "Click1", utm_source: "ig" }, url: "https://x.in/a", host: "x.in" }).l).toEqual({ fbclid: "Click1", utm_source: "ig" });
    expect(mergeTracking(s1, { touch: { gclid: "G1" }, url: "https://x.in/a", host: "x.in" }).l).toEqual({ gclid: "G1" });
  });

  it("keeps the landing page's whole query (the full Meta template)", () => {
    const url =
      "https://x.in/optin?utm_source=facebook&utm_medium=paid_social&utm_campaign=Diwali%20Sale%202026&utm_content=Video%201%20-%20Hook%20A&utm_term=Chennai%2025-45" +
      "&utm_id=120210000000000001&utm_campaign_id=120210000000000001&utm_adset=Chennai%2025-45&utm_adset_id=120210000000000002&utm_ad=Video%201%20-%20Hook%20A" +
      "&utm_ad_id=120210000000000003&placement=Facebook_Mobile_Feed&site_source_name=fb&fbclid=IwAR0abcdefghijklmnopqrstuvwxyz0123456789";
    const s = mergeTracking(null, { touch: parseTouch(url), url, host: "x.in" });
    expect(s.lp).toBe(url);
    expect(decodeState(encodeState(s))?.lp).toBe(url);
  });

  it("our own pages aren't a referrer; a first direct visit lets a later ad set the first touch", () => {
    const s1 = mergeTracking(null, { touch: null, url: "https://x.in/", referrer: "https://x.in/other", host: "x.in" });
    expect(s1).toEqual({ lp: "https://x.in/", ir: "direct" });
    const s2 = mergeTracking(s1, { touch: ad2, url: "https://x.in/b", host: "x.in" });
    expect(s2).toMatchObject({ f: ad2, l: ad2, lp: "https://x.in/" });
  });
});

describe("the state cookie", () => {
  it("round-trips and reads anything malformed as no state", () => {
    const s: TrackingState = { f: { utm_source: "fb" }, l: { utm_source: "google", gclid: "Cj0" }, lp: "https://x.in/", ir: "https://g.co/" };
    expect(decodeState(encodeState(s))).toEqual(s);
    expect(decodeState("%%%")).toBeNull();
    expect(decodeState(encodeFields({ hello: "x" }))).toEqual({});
    expect(decodeState(undefined)).toBeNull();
    // Values from a tampered cookie are cleaned like address parameters.
    const tampered = Buffer.from(JSON.stringify({ l: { utm_source: "{{x}}", utm_medium: "ok" }, lp: "javascript:alert(1)" })).toString("base64url");
    expect(decodeState(tampered)).toEqual({ l: { utm_medium: "ok" } });
  });

  it("stays under the size limit (long addresses are shortened, touches kept)", () => {
    const big = "https://x.in/?" + "q=".padEnd(990, "x");
    const touch = Object.fromEntries(TOUCH_KEYS.map((k) => [k, "v".repeat(60)]));
    const out = encodeState({ f: touch, l: touch, lp: big, ir: big });
    expect(out.length).toBeLessThanOrEqual(STATE_MAX_BYTES);
    expect(decodeState(out)!.f).toEqual(touch);
  });
});

describe("visitTracking (the proxy's cookie rules)", () => {
  const visit = (url: string, cookies: Record<string, string> = {}, referrer?: string) =>
    visitTracking({ url, cookie: jar(cookies), referrer, host: "x.in", nowMs: NOW, rand: () => "1234567890", id: () => "11111111-2222-4333-8444-555555555555" });
  const names = (r: ReturnType<typeof visit>) => r.set.map((c) => c.name).sort();

  it("a first ad visit sets fbc, fbp, visitor, session and state", () => {
    const r = visit("https://x.in/p/a?utm_source=fb&fbclid=AbC");
    expect(names(r)).toEqual([COOKIE.fbc, COOKIE.fbp, COOKIE.state, COOKIE.session, COOKIE.visitor].sort());
    expect(r.set.find((c) => c.name === "_fbc")).toMatchObject({ value: `fb.1.${NOW}.AbC`, httpOnly: false, maxAge: 90 * 86_400 });
    expect(r.set.find((c) => c.name === "_fbp")).toMatchObject({ value: `fb.1.${NOW}.1234567890`, httpOnly: false });
    expect(r.set.find((c) => c.name === "_asr_vid")).toMatchObject({ httpOnly: true, maxAge: 365 * 86_400 });
    expect(r.set.find((c) => c.name === "_asr_sid")).toMatchObject({ httpOnly: true, maxAge: 1800 });
    expect(r.fields).toMatchObject({ utm_source: "fb", first_utm_source: "fb", fbclid: "AbC", first_fbclid: "AbC", fbc: `fb.1.${NOW}.AbC`, landing_page_url: "https://x.in/p/a?utm_source=fb&fbclid=AbC" });
  });

  it("a return visit with the same fbclid keeps fbc, reuses fbp (the Pixel's own) and only renews the session", () => {
    const first = visit("https://x.in/p/a?utm_source=fb&fbclid=AbC");
    const cookies = Object.fromEntries(first.set.map((c) => [c.name, c.value]));
    cookies._fbp = `fb.1.${NOW - 5000}.9999999999`; // set by the Meta Pixel
    const again = visit("https://x.in/p/a?utm_source=fb&fbclid=AbC", cookies);
    expect(names(again)).toEqual([COOKIE.session]);
    expect(again.fields.fbp).toBe(cookies._fbp);
    const other = visit("https://x.in/p/a?utm_source=fb&fbclid=New9", cookies);
    expect(other.set.find((c) => c.name === "_fbc")!.value).toBe(`fb.1.${NOW}.New9`);
  });
});

describe("first touch per client account on the shared address", () => {
  const A = "0b5e8c1a-1111-4aaa-8bbb-000000000001";
  const B = "0b5e8c1a-2222-4aaa-8bbb-000000000002";
  const cookieA = `_asr_t_${A.replace(/-/g, "")}`;
  const cookieB = `_asr_t_${B.replace(/-/g, "")}`;
  const visit = (url: string, cookies: Record<string, string> = {}) =>
    visitTracking({ url, cookie: jar(cookies), host: "app.test", nowMs: NOW, rand: () => "1234567890", id: () => "11111111-2222-4333-8444-555555555555" });
  const jarOf = (...visits: ReturnType<typeof visit>[]) => Object.fromEntries(visits.flatMap((v) => v.set.map((c) => [c.name, c.value])));

  it("pages under /p/<account> and /site/<account> keep their own state cookie; everything else shares _asr_t", () => {
    expect(stateCookieFor(`https://app.test/p/${A}/offer?utm_source=fb`)).toBe(cookieA);
    expect(stateCookieFor(`https://app.test/site/${B.toUpperCase()}/home`)).toBe(cookieB);
    for (const url of ["https://clientdomain.in/offer", "https://app.test/f/abc", `https://app.test/book/${A}`, "https://app.test/p/not-an-id/x", null, "::"]) {
      expect(stateCookieFor(url)).toBe(COOKIE.state);
    }
  });

  it("a visitor's ad click on one client's page isn't another client's first touch", () => {
    const first = visit(`https://app.test/p/${A}/offer?utm_source=fb&utm_campaign=a-launch`);
    expect(first.set.map((c) => c.name)).toContain(cookieA);
    expect(first.set.map((c) => c.name)).not.toContain(COOKIE.state);
    const second = visit(`https://app.test/p/${B}/webinar?utm_source=google&utm_campaign=b-webinar`, jarOf(first));
    expect(second.fields).toMatchObject({ first_utm_source: "google", first_utm_campaign: "b-webinar", landing_page_url: `https://app.test/p/${B}/webinar?utm_source=google&utm_campaign=b-webinar` });
    // Back on the first client's page: still its own first touch.
    const back = visit(`https://app.test/p/${A}/thanks`, jarOf(first, second));
    expect(back.fields).toMatchObject({ first_utm_campaign: "a-launch" });

    // A submission from B's page reads B's state (the Referer says which page it came from), not A's.
    const cookies = jarOf(first, second);
    const sub = (referer: string) => captureRequestTracking({ headers: headers({ referer }), cookie: jar(cookies), body: {}, nowMs: NOW });
    expect(sub(`https://app.test/p/${B}/webinar`)).toMatchObject({ first_utm_campaign: "b-webinar" });
    expect(sub(`https://app.test/p/${A}/offer`)).toMatchObject({ first_utm_campaign: "a-launch" });
    // From anywhere else: the shared cookie (none here), so the browser's values fill in.
    expect(sub("https://app.test/f/form-1").first_utm_campaign).toBeUndefined();
  });
});

describe("shouldTrack", () => {
  it("skips prefetches and robots", () => {
    expect(shouldTrack(headers({ "user-agent": CHROME }))).toBe(true);
    expect(shouldTrack(headers({ "user-agent": CHROME, "sec-purpose": "prefetch;prerender" }))).toBe(false);
    expect(shouldTrack(headers({ "user-agent": CHROME, purpose: "prefetch" }))).toBe(false);
    expect(shouldTrack(headers({ "user-agent": CHROME, "next-router-prefetch": "1" }))).toBe(false);
    expect(shouldTrack(headers({ "user-agent": "facebookexternalhit/1.1" }))).toBe(false);
    expect(shouldTrack(headers({ "user-agent": "Googlebot/2.1" }))).toBe(false);
    expect(shouldTrack(headers({ "user-agent": "Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Mobile Safari/537.36 Chrome-Lighthouse" }))).toBe(false);
    expect(shouldTrack(headers({ "user-agent": "ASR-cache-warm/1.0" }))).toBe(false);
    expect(shouldTrack(headers({}))).toBe(false);
  });

  it("a headless Chrome is a browser, not a robot (automated launch tests)", () => {
    expect(shouldTrack(headers({ "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/156.0.8078.4 Safari/537.36" }))).toBe(true);
  });
});

describe("submissions: what the server stores", () => {
  it("sanitizes what the browser sends: tracking keys only, never IP or browser, valid fbc / fbp / ids", () => {
    expect(
      sanitizeIncoming({ utm_source: " fb ", ip_address: "1.2.3.4", user_agent: "spoofed", fbc: "bad", fbp: `fb.1.${NOW}.12`, visitor_id: "x", event_id: "evt-12345678", landing_page_url: "javascript:alert(1)", hello: "x", first_utm_source: "{{a}}" }),
    ).toEqual({ utm_source: "fb", fbp: `fb.1.${NOW}.12`, event_id: "evt-12345678" });
    expect(sanitizeIncoming(null)).toEqual({});
    expect(sanitizeIncoming(["x"])).toEqual({});
  });

  it("fills gaps from the browser without mixing touches", () => {
    const server = { utm_source: "fb", first_utm_source: "fb" };
    expect(fillFromBrowser(server, { utm_source: "google", utm_campaign: "brand", fbp: "p" })).toEqual({ utm_source: "fb", first_utm_source: "fb", fbp: "p" });
    // No server touch (an embed on another site): the browser's touch is the latest and the first.
    expect(fillFromBrowser({}, { utm_source: "google", utm_campaign: "brand" })).toEqual({ utm_source: "google", utm_campaign: "brand", first_utm_source: "google", first_utm_campaign: "brand" });
  });

  it("takes the IP and browser from the request, makes fbc from an fbclid, keeps the browser's event id", () => {
    const state = encodeState({ f: { utm_source: "fb", fbclid: "AbC" }, l: { utm_source: "fb", fbclid: "AbC" }, lp: "https://x.in/p" });
    const t = captureRequestTracking({
      headers: headers({ "x-forwarded-for": "2401:4900:1c1a::1, 10.0.0.1", "user-agent": CHROME, referer: "https://x.in/p/thanks" }),
      cookie: jar({ [COOKIE.state]: state, _fbp: `fb.1.${NOW}.42`, _asr_vid: "vid-12345678", _asr_sid: "sid-12345678" }),
      body: { ip_address: "6.6.6.6", user_agent: "spoof", event_id: "evt-abcdef12" },
      nowMs: NOW,
    });
    expect(t).toEqual({
      utm_source: "fb", first_utm_source: "fb", fbclid: "AbC", first_fbclid: "AbC", landing_page_url: "https://x.in/p",
      fbp: `fb.1.${NOW}.42`, visitor_id: "vid-12345678", session_id: "sid-12345678",
      fbc: `fb.1.${NOW}.AbC`, ip_address: "2401:4900:1c1a::1", user_agent: CHROME, event_source_url: "https://x.in/p/thanks", event_id: "evt-abcdef12",
    });
    const fresh = captureRequestTracking({ headers: headers({ "x-real-ip": "203.0.113.7" }), cookie: jar({}), body: {}, nowMs: NOW });
    expect(fresh.ip_address).toBe("203.0.113.7");
    expect(fresh.event_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("a Facebook lead from forms.js or an older cookie gets its ad set and ad from utm_term / utm_content", () => {
    // An older cookie (latest touch) and forms.js's values (first touch, since the server has none).
    const state = encodeState({ l: { utm_source: "facebook", utm_term: "Women 25-40", utm_content: "Reel 1" } });
    const t = captureRequestTracking({
      headers: headers({}),
      cookie: jar({ [COOKIE.state]: state }),
      body: { first_utm_source: "ig", first_utm_term: "Broad", first_utm_content: "Static 2", first_utm_ad: "Named" },
      nowMs: NOW,
    });
    expect([t.utm_adset, t.utm_ad, t.first_utm_adset, t.first_utm_ad]).toEqual(["Women 25-40", "Reel 1", "Broad", "Named"]);
    const google = captureRequestTracking({ headers: headers({}), cookie: jar({ [COOKIE.state]: encodeState({ l: { utm_source: "google", utm_term: "shoes" } }) }), body: {}, nowMs: NOW });
    expect(google.utm_adset).toBeUndefined();
  });

  it("only real IP addresses count", () => {
    expect(isValidIp("203.0.113.7")).toBe(true);
    expect(isValidIp("2401:4900::1")).toBe(true);
    expect(isValidIp("999.1.1.1")).toBe(false);
    expect(isValidIp("1.2.3.4:80")).toBe(false);
    expect(isValidIp("::1::2")).toBe(false);
    expect(requestIp(headers({ "x-forwarded-for": "unknown, 198.51.100.1" }))).toBe("198.51.100.1");
    expect(requestIp(headers({}))).toBeNull();
  });

  it("cleanTracking keeps catalog keys within each field's length", () => {
    expect(cleanTracking({ utm_source: " fb ", user_agent: "u".repeat(501), x: "y", ip_address: "1.2.3.4" })).toEqual({ utm_source: "fb", ip_address: "1.2.3.4" });
  });

  it("trackingToFields maps state and ids to the catalog keys", () => {
    expect(trackingToFields({ f: { gclid: "G1" }, l: { gclid: "G2" } }, { fbc: "bad", fbp: `fb.1.${NOW}.1`, visitorId: "short" })).toEqual({ gclid: "G2", first_gclid: "G1", fbp: `fb.1.${NOW}.1` });
  });

  it("the proxy → page header round-trips through the same sanitizer", () => {
    expect(decodeFields(encodeFields({ utm_source: "fb", ip_address: "1.2.3.4" }))).toEqual({ utm_source: "fb" });
    expect(decodeFields("!!")).toEqual({});
  });
});

// A tiny DOM, enough for the tracker's form autofill.
function fakeDom(forms: { action: string; inputs?: { name: string; value: string }[] }[]) {
  const listeners: Record<string, (e: unknown) => void> = {};
  const els = forms.map((f) => {
    const inputs = (f.inputs ?? []).map((i) => ({ ...i, type: "text", attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; }, hasAttribute(k: string) { return k in this.attrs; } }));
    return {
      tagName: "FORM",
      inputs,
      getAttribute: (n: string) => (n === "action" ? f.action : null),
      querySelector(sel: string) {
        const name = /name="([^"]+)"/.exec(sel)![1];
        return this.inputs.find((i) => i.name === name) ?? null;
      },
      appendChild(el: (typeof inputs)[number]) {
        this.inputs.push(el);
      },
    };
  });
  const document = {
    readyState: "complete",
    forms: els,
    createElement: () => ({ type: "", name: "", value: "", attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; }, hasAttribute(k: string) { return k in this.attrs; } }),
    addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = fn),
  };
  return { document, forms: els, submit: (i: number) => listeners.submit!({ target: els[i] }) };
}

describe("website pages: the tracker script", () => {
  it("goes right after <head>, else after <html>, else first", () => {
    expect(injectTrackerIntoHtml("<!doctype html><html><head><title>x</title></head></html>", "<S>")).toBe("<!doctype html><html><head>\n<S><title>x</title></head></html>");
    expect(injectTrackerIntoHtml('<html lang="en"><body><header>h</header></body></html>', "<S>")).toBe('<html lang="en">\n<S><body><header>h</header></body></html>');
    expect(injectTrackerIntoHtml("<p>hi</p>", "<S>")).toBe("<S>\n<p>hi</p>");
  });

  it("can't be broken out of by a value, and never changes the address", () => {
    const s = trackerScript({ utm_source: "</script><script>alert(1)</script>" });
    expect(s.match(/<\/script>/g)).toHaveLength(1);
    expect(s).toContain("\\u003c/script\\u003e");
    expect(trackerCode({}, { autofill: true })).not.toMatch(/history|replaceState|pushState|location\.(href|search)\s*=/);
  });

  it("adds the tracking inputs to website forms once, renews the event id on each submit, leaves other forms and authors' values alone", () => {
    const dom = fakeDom([
      { action: "/api/forms/site/abc", inputs: [{ name: "email", value: "" }, { name: "utm_source", value: "author-set" }] },
      { action: "https://elsewhere.example/subscribe" },
    ]);
    const code = trackerCode({ utm_campaign: "diwali", fbp: `fb.1.${NOW}.1`, ip_address: "1.2.3.4" }, { autofill: true });
    const win: Record<string, unknown> = {};
    (globalThis as { location?: unknown }).location = { href: "https://x.in/p/offer?utm_campaign=diwali" };
    new Function("window", "document", code)(win, dom.document);
    const form = dom.forms[0]!;
    const value = (n: string) => form.inputs.find((i) => i.name === n)?.value;
    expect(form.inputs).toHaveLength(2 + PAGE_KEYS.length - 1); // utm_source was already there
    expect(value("utm_campaign")).toBe("diwali");
    expect(value("utm_source")).toBe("author-set");
    expect(value("ip_address")).toBeUndefined(); // the server adds IP and browser itself
    expect(dom.forms[1]!.inputs).toHaveLength(0);

    dom.submit(0);
    const firstId = value("event_id");
    expect(firstId).toMatch(/^[0-9a-f-]{36}$/);
    expect(value("event_source_url")).toBe("https://x.in/p/offer?utm_campaign=diwali");
    dom.submit(0);
    expect(form.inputs).toHaveLength(2 + PAGE_KEYS.length - 1);
    expect(value("event_id")).not.toBe(firstId);
    // window.asrTracking.get(): this visit's values with the page and a fresh event id.
    const got = (win.asrTracking as { get: () => Record<string, string> }).get();
    expect(got).toMatchObject({ utm_campaign: "diwali", fbp: `fb.1.${NOW}.1`, event_source_url: "https://x.in/p/offer?utm_campaign=diwali" });
    expect(got.ip_address).toBeUndefined();
    delete (globalThis as { location?: unknown }).location;
  });
});

describe("tracker on pages from the edge cache", () => {
  const run = (cookie: string, hash = "") => {
    const w: Record<string, unknown> = {};
    const g = globalThis as unknown as { location?: unknown; navigator?: unknown };
    const saved = { location: g.location, navigator: g.navigator };
    g.location = { hash, href: "https://lp.example.com/" };
    try {
      new Function("window", "document", trackerCode({}, {}))(w, { cookie });
    } finally {
      g.location = saved.location;
    }
    return (w.asrTracking as { data: Record<string, string> }).data;
  };
  const visit = { visitor_id: "11111111-2222-4333-8444-555555555555", utm_source: "fb", landing_page_url: "https://lp.example.com/?x=é" };

  it("reads this visit's tracking from the proxy's short-lived cookie", () => {
    const data = run(`a=1; ${PAGE_VISIT_COOKIE}=${encodeFields(visit)}; b=2`);
    expect(data).toMatchObject(visit);
  });

  it("lets a pop-up form take the page's tracking from #asr_trk, over its own", () => {
    const data = run(`${PAGE_VISIT_COOKIE}=${encodeFields(visit)}`, `#asr_trk=${encodeFields({ utm_source: "parent", utm_campaign: "launch" })}`);
    expect(data).toMatchObject({ visitor_id: visit.visitor_id, utm_source: "parent", utm_campaign: "launch" });
  });

  it("ignores keys that aren't tracking fields and broken values", () => {
    const data = run(`${PAGE_VISIT_COOKIE}=${encodeFields({ visitor_id: visit.visitor_id, evil: "x" } as never)}`, "#asr_trk=%%%");
    expect(data).toEqual({ visitor_id: visit.visitor_id });
  });

  it("keeps the server's values on pages rendered per visit", () => {
    const w: Record<string, unknown> = {};
    (globalThis as unknown as { location: unknown }).location = { hash: "", href: "https://x/" };
    new Function("window", "document", trackerCode({ visitor_id: visit.visitor_id, utm_source: "server" }, {}))(w, { cookie: `${PAGE_VISIT_COOKIE}=${encodeFields({ ...visit, utm_source: "cookie" })}` });
    expect((w.asrTracking as { data: Record<string, string> }).data.utm_source).toBe("server");
  });
});

describe("a pop-up preloaded before the page had its visit (forms.js frame)", () => {
  const PAGE = "https://lp.example.com/?utm_source=pmtest";
  const FRAME = "https://lp.example.com/f/faf59fb2-dac1-4eb9-9f2a-d324fa871788?embed=1&asr_parent=1&asr_popup=1&asr_style=eyJ4IjoxfQ";
  const fresh = { visitor_id: "9de3f1e8-0000-4000-8000-000000000001", session_id: "9de3f1e8-0000-4000-8000-000000000002", utm_source: "pmtest", fbclid: "PMCLICK", fbc: "fb.1.1796773828367.PMCLICK", fbp: "fb.1.1796773828367.5494685112", event_source_url: PAGE };
  type Tr = { get: () => Record<string, string>; sync?: (ms?: number) => Promise<Record<string, string>>; data: Record<string, string> };
  // The frame as forms.js loaded it early: only the page's address came with #asr_trk.
  const inFrame = () => {
    const listeners: ((e: { data: unknown; source: unknown }) => void)[] = [];
    const asked: unknown[] = [];
    const parent = { postMessage: (m: unknown) => asked.push(m) };
    const w: Record<string, unknown> = { parent, addEventListener: (n: string, f: (e: { data: unknown; source: unknown }) => void) => n === "message" && listeners.push(f) };
    const g = globalThis as unknown as { location?: unknown };
    const saved = g.location;
    const hash = `#asr_trk=${encodeFields({ event_source_url: PAGE })}`;
    g.location = { hash, href: FRAME + hash };
    try {
      new Function("window", "document", trackerCode({}, {}))(w, { cookie: "" });
    } finally {
      g.location = saved;
    }
    const post = (data: unknown, source: unknown = parent) => listeners.forEach((f) => f({ data, source }));
    return { t: w.asrTracking as Tr, post, asked, parent };
  };

  it("takes the page's tracking when the page sends it later", () => {
    const { t, post } = inFrame();
    expect(t.get().visitor_id).toBeUndefined();
    post({ type: "asr:trk", trk: fresh });
    expect(t.get()).toMatchObject({ visitor_id: fresh.visitor_id, session_id: fresh.session_id, utm_source: "pmtest", fbclid: "PMCLICK", fbc: fresh.fbc, fbp: fresh.fbp, event_source_url: PAGE });
  });

  it("keeps the page's own referrer (an address or 'direct'), never anything else", () => {
    const { t, post } = inFrame();
    type R = Tr & { referrer?: string };
    expect((t as R).referrer).toBeUndefined();
    post({ type: "asr:trk", trk: fresh, ref: "javascript:alert(1)" });
    expect((t as R).referrer).toBeUndefined();
    post({ type: "asr:trk", trk: fresh, ref: "direct" });
    expect((t as R).referrer).toBe("direct");
    post({ type: "asr:trk", trk: fresh, ref: "https://l.facebook.com/" });
    expect((t as R).referrer).toBe("https://l.facebook.com/");
  });

  it("sync asks the page right before a submission and waits for its answer", async () => {
    const { t, post, asked } = inFrame();
    const p = t.sync!(2000);
    expect(asked).toEqual([{ type: "asr:trk:get" }]);
    post({ type: "asr:trk", trk: fresh });
    expect(await p).toMatchObject({ visitor_id: fresh.visitor_id, utm_source: "pmtest", fbp: fresh.fbp });
  });

  it("only the page around the frame can send it; without an answer, sync goes on with what it has", async () => {
    const { t, post } = inFrame();
    post({ type: "asr:trk", trk: { visitor_id: "6601bc94-0000-4000-8000-000000000003" } }, {});
    expect(t.get().visitor_id).toBeUndefined();
    const out = await t.sync!(20);
    expect(out.event_source_url).toBe(PAGE);
    expect(out.visitor_id).toBeUndefined();
  });

  it("an edge-cached page says it's still getting its visit (forms.js waits for it)", async () => {
    const w: Record<string, unknown> = { dispatchEvent: () => true };
    let answer: (v: unknown) => void = () => {};
    const g = globalThis as unknown as { location?: unknown; fetch?: unknown };
    const saved = { location: g.location, fetch: g.fetch };
    g.location = { hash: "", href: PAGE };
    g.fetch = () => new Promise((r) => (answer = r));
    try {
      new Function("window", "document", trackerCode({}, {}))(w, { cookie: "", referrer: "" });
      const t = w.asrTracking as Tr & { pending?: boolean };
      expect(t.pending).toBe(true);
      answer({ ok: true, json: async () => ({ fields: fresh }) });
      await new Promise((r) => setTimeout(r, 0));
      expect(t.pending).toBe(false);
      expect(t.get().visitor_id).toBe(fresh.visitor_id);
    } finally {
      g.location = saved.location;
      g.fetch = saved.fetch;
    }
  });
});

describe("launch fixes: pop-up page address, Cloudflare IP, direct visits", () => {
  const FRAME = "https://lp.example.com/f/faf59fb2-dac1-4eb9-9f2a-d324fa871788?embed=1&asr_parent=1&asr_popup=1&asr_style=eyJ4IjoxfQ";
  const getIn = (href: string, hash = "") => {
    const w: Record<string, unknown> = {};
    const g = globalThis as unknown as { location?: unknown };
    const saved = g.location;
    g.location = { hash, href: href + hash };
    try {
      new Function("window", "document", trackerCode({}, {}))(w, { cookie: "" });
      return (w.asrTracking as { get: () => Record<string, string> }).get();
    } finally {
      g.location = saved;
    }
  };

  it("a pop-up's event_source_url is the page around it, never the frame's address", () => {
    const t = getIn(FRAME, `#asr_trk=${encodeFields({ event_source_url: "https://lp.example.com/?utm_source=fb", utm_source: "fb" })}`);
    expect(t.event_source_url).toBe("https://lp.example.com/?utm_source=fb");
    // No page address in the hand-over: the frame's own, cleaned.
    expect(getIn(FRAME).event_source_url).toBe("https://lp.example.com/f/faf59fb2-dac1-4eb9-9f2a-d324fa871788");
    expect(getIn("https://lp.example.com/?utm_source=x").event_source_url).toBe("https://lp.example.com/?utm_source=x");
  });

  it("stored addresses lose forms.js's internal parameters", () => {
    const clean = sanitizeIncoming({ event_source_url: `${FRAME}#asr_trk=abc`, landing_page_url: "https://lp.example.com/?embed=1&utm_source=fb" });
    expect(clean.event_source_url).toBe("https://lp.example.com/f/faf59fb2-dac1-4eb9-9f2a-d324fa871788");
    expect(clean.landing_page_url).toBe("https://lp.example.com/?embed=1&utm_source=fb"); // a page's own embed=1 stays
  });

  it("the visitor's IP behind Cloudflare comes from cf-connecting-ip", () => {
    const h = (o: Record<string, string>) => new Headers(o);
    expect(requestIp(h({ "cf-connecting-ip": "49.36.10.20", "x-forwarded-for": "172.68.1.1, 76.76.21.21", "x-real-ip": "172.68.1.1" }))).toBe("49.36.10.20");
    expect(requestIp(h({ "cf-connecting-ip": "not-an-ip", "x-real-ip": "49.36.10.21", "x-forwarded-for": "172.68.1.1" }))).toBe("49.36.10.21");
    expect(requestIp(h({ "x-forwarded-for": "49.36.10.22, 172.68.1.1" }))).toBe("49.36.10.22");
  });

  it("a first visit without a referrer is 'direct'; a later visit doesn't change it, a real referrer wins", () => {
    const first = mergeTracking(null, { touch: null, url: "https://lp.example.com/", referrer: null, host: "lp.example.com" });
    expect(first.ir).toBe("direct");
    expect(mergeTracking(first, { touch: null, url: "https://lp.example.com/b", referrer: "https://google.com/", host: "lp.example.com" }).ir).toBe("direct");
    expect(mergeTracking(null, { touch: null, url: "https://lp.example.com/", referrer: "https://google.com/x", host: "lp.example.com" }).ir).toBe("https://google.com/x");
    expect(decodeState(encodeState(first))?.ir).toBe("direct");
    expect(sanitizeIncoming({ initial_referrer: "direct" }).initial_referrer).toBe("direct");
    expect(sanitizeIncoming({ initial_referrer: "javascript:alert(1)" }).initial_referrer).toBeUndefined();
  });
});
