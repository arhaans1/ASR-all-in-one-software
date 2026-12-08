import { agencyMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { analyseHomePage, auditGrade, auditScores, auditUrl, auditWebsite, createAgency, deleteProspectAudit, getProspectAudit, listProspectAudits, runProspectAudit } from "../src";

// docs/PROSPECTING.md
const GOOD = `<!doctype html><html lang="en"><head>
<title>Dental clinic in Pune | Smile Dental</title>
<meta name="description" content="Gentle family dentistry in Kothrud, Pune: cleanings, braces, implants. Open Monday to Saturday.">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta property="og:image" content="https://smile.example/share.jpg">
<link rel="canonical" href="https://smile.example/"><link rel="icon" href="/favicon.ico">
<script async src="https://www.googletagmanager.com/gtag/js?id=G-ABC123"></script>
<script>gtag('config', 'G-ABC123'); gtag('config', 'AW-99887766'); !function(f,b,e,v){}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js'); fbq('init', '123');</script>
</head><body>
<h1>Gentle dentistry in Pune</h1>
<img src="a.jpg" alt="Clinic"><img src="b.jpg" alt="Dr Rao">
<a href="tel:+919000011111">+91 90000 11111</a> <a href="mailto:hi@smile.example">hi@smile.example</a>
<a href="https://wa.me/919000011111">WhatsApp us</a> <a href="https://calendly.com/smile/visit">Book a visit</a>
<form action="/enquiry"><input name="phone"></form>
<section><h2>What our patients say</h2><p>★★★★★ Lovely staff</p></section>
<a href="https://maps.google.com/?q=Smile+Dental">Find us</a>
<a href="https://www.instagram.com/smiledental">Instagram</a> <a href="https://www.facebook.com/smiledental">Facebook</a>
<a href="/privacy">Privacy policy</a>
<script src="https://embed.tawk.to/abc/default" async></script>
</body></html>`;
const BARE = `<html><head><title>Home</title></head><body><h1>Welcome</h1><h1>To our site</h1><img src="x.jpg"><p>Call us</p></body></html>`;

type Page = { status?: number; type?: string; body?: string; location?: string };
const site = (pages: Record<string, Page>) =>
  (async (input: string | URL | Request) => {
    const p = pages[String(input)];
    if (!p) return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
    if (p.location) return new Response(null, { status: p.status ?? 301, headers: { location: p.location } });
    return new Response(p.body ?? "", { status: p.status ?? 200, headers: { "content-type": p.type ?? "text/html; charset=utf-8" } });
  }) as typeof fetch;
const publicDns = async () => ["93.184.216.34"];
let clock = 0;
const deps = (pages: Record<string, Page>) => ({ fetch: site(pages), lookup: publicDns, now: () => (clock += 400) });

let t: TestDb;
let owner: string;
let staff: string;
let staff2: string;
let outsider: string;
let agencyId: string;
const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  staff2 = await t.createUser("staff2@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  await t.admin.insert(agencyMembers).values([
    { agencyId, userId: staff, role: "staff" },
    { agencyId, userId: staff2, role: "staff" },
  ]);
  await as(outsider, (tx) => createAgency(tx, { name: "Other", slug: "other" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("prospecting: website audits", () => {
  it("normalises addresses to https", () => {
    expect(auditUrl("smile.example")).toBe("https://smile.example/");
    expect(auditUrl("http://smile.example/about#x")).toBe("https://smile.example/about");
    expect(() => auditUrl("")).toThrow("Type the website's address");
    expect(() => auditUrl("ftp://smile.example")).toThrow("isn't a web address");
    expect(() => auditUrl("localhost")).toThrow("isn't a web address");
  });

  it("scores a well-built home page high and a bare one low, with a fix for each miss", () => {
    const good = analyseHomePage(GOOD, "https://smile.example/", { robots: true, sitemap: true, loadMs: 900, bytes: 40_000 });
    expect(good.title).toBe("Dental clinic in Pune | Smile Dental");
    expect(good.checks.filter((c) => !c.pass).map((c) => c.key)).toEqual([]);
    expect(good.socials).toEqual(["Facebook", "Instagram"]);
    expect(auditScores(good.checks)).toEqual({ overall: 100, seo: 100, leads: 100, tracking: 100, trust: 100 });

    const bare = analyseHomePage(BARE, "https://bare.example/", { robots: false, sitemap: false, loadMs: 4200, bytes: 2000 });
    const failed = bare.checks.filter((c) => !c.pass).map((c) => c.key);
    expect(failed).toEqual(expect.arrayContaining(["title", "description", "h1", "mobile", "speed", "sitemap", "robots", "alt", "form", "call", "whatsapp", "chat", "booking", "pixel", "analytics", "contact", "reviews", "privacy"]));
    expect(bare.checks.find((c) => c.key === "h1")!.detail).toBe("2 main headings");
    expect(bare.checks.find((c) => c.key === "speed")!.detail).toContain("4.2 s");
    for (const c of bare.checks.filter((x) => !x.pass)) expect(c.fix.length).toBeGreaterThan(20);
    const s = auditScores(bare.checks);
    expect(s.overall).toBeLessThan(15);
    expect(s.tracking).toBe(0);
    expect(auditGrade(s.overall)).toBe("Poor");
    expect(auditGrade(65)).toBe("Needs work");
    expect(auditGrade(85)).toBe("Good");
  });

  it("reads the site over checked redirects, with robots.txt and sitemap.xml", async () => {
    const r = await auditWebsite("smile.example", deps({
      "https://smile.example/": { location: "https://www.smile.example/" },
      "https://www.smile.example/": { body: GOOD },
      "https://www.smile.example/robots.txt": { type: "text/plain", body: "User-agent: *\nAllow: /\nSitemap: https://www.smile.example/sitemap.xml" },
      "https://www.smile.example/sitemap.xml": { type: "application/xml", body: "<urlset><url><loc>https://www.smile.example/</loc></url></urlset>" },
    }));
    expect(r).toMatchObject({ url: "https://smile.example/", finalUrl: "https://www.smile.example/", title: "Dental clinic in Pune | Smile Dental", loadMs: 400 });
    expect(r.scores.overall).toBe(100);

    // A site that answers every address with its home page (robots.txt and sitemap.xml are HTML): not counted.
    const spa = await auditWebsite("https://spa.example/", deps({ "https://spa.example/": { body: BARE }, "https://spa.example/robots.txt": { body: BARE }, "https://spa.example/sitemap.xml": { body: BARE } }));
    expect(spa.checks.filter((c) => c.key === "robots" || c.key === "sitemap").map((c) => c.pass)).toEqual([false, false]);
  });

  it("refuses private addresses (also after a redirect), files and dead sites", async () => {
    await expect(auditWebsite("https://intranet.example/", { fetch: site({}), lookup: async () => ["10.0.0.5"] })).rejects.toThrow(/isn't public/);
    await expect(auditWebsite("https://smile.example/", deps({ "https://smile.example/": { location: "https://127.0.0.1/admin" } }))).rejects.toThrow(/isn't public/);
    await expect(auditWebsite("https://smile.example/", deps({ "https://smile.example/": { type: "application/pdf", body: "%PDF" } }))).rejects.toThrow("isn't a web page");
    await expect(auditWebsite("https://smile.example/", deps({ "https://smile.example/": { status: 500, body: "oops" } }))).rejects.toThrow("answered 500");
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(auditWebsite("https://smile.example/", { fetch: down, lookup: publicDns })).rejects.toThrow("Couldn't open https://smile.example");
  });

  it("saves audits for the agency: its team sees them, others don't; the runner or a team manager deletes", async () => {
    const pages = { "https://smile.example/": { body: GOOD } };
    const id = await as(staff, (tx) => runProspectAudit(tx, { agencyId, userId: staff }, { businessName: "  Smile Dental ", url: "smile.example" }, deps(pages)));
    const audit = await as(staff2, (tx) => getProspectAudit(tx, id));
    expect(audit).toMatchObject({ businessName: "Smile Dental", url: "https://smile.example/", score: audit!.result.scores.overall, agencyId, createdBy: staff });
    expect(audit!.result.checks.length).toBeGreaterThan(20);
    expect((await as(owner, (tx) => listProspectAudits(tx, agencyId))).map((a) => a.id)).toEqual([id]);
    expect(await as(outsider, (tx) => getProspectAudit(tx, id))).toBeNull();
    expect(await as(outsider, (tx) => listProspectAudits(tx, agencyId))).toEqual([]);
    await expect(as(outsider, (tx) => runProspectAudit(tx, { agencyId, userId: outsider }, { businessName: "X", url: "smile.example" }, deps(pages)))).rejects.toThrow("Only this agency's team");
    await expect(as(staff, (tx) => runProspectAudit(tx, { agencyId, userId: staff }, { businessName: " ", url: "smile.example" }, deps(pages)))).rejects.toThrow("business's name");

    // Outside the agency it can't be deleted; the owner (who manages the team) can.
    await expect(as(outsider, (tx) => deleteProspectAudit(tx, agencyId, id))).rejects.toThrow("Only the person who ran this audit");
    await as(owner, (tx) => deleteProspectAudit(tx, agencyId, id));
    expect(await as(staff, (tx) => listProspectAudits(tx, agencyId))).toEqual([]);
    // And the person who ran one can delete their own.
    const mine = await as(staff2, (tx) => runProspectAudit(tx, { agencyId, userId: staff2 }, { businessName: "Bare", url: "bare.example" }, deps({ "https://bare.example/": { body: BARE } })));
    await as(staff2, (tx) => deleteProspectAudit(tx, agencyId, mine));
    expect(await as(owner, (tx) => getProspectAudit(tx, mine))).toBeNull();
  });
});
