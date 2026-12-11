import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { emailLogoBadgeUrl, emailLogoHtml, emailLogoPreview } from "../src/email-footer";
import { emailLogoBadge, emailLogoDarkCopy, emailLogoOriginal, fetchEmailLogoImage, parseEmailLogoQuery } from "../src/email-logo-image";

// Email logos in dark mode: a stored logo is shown as a badge (the logo baked onto white inside the image), which
// Gmail's dark mode can't darken.
const ENV = { APP_URL: "https://crm.example.test", NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co" };
const STORED = "https://proj.supabase.co/storage/v1/object/public/branding/ag/sub/logo-1.png";

/** A one-colour "logo" (black like Yash's, or white) on a transparent background, or on its own solid background. */
const logoOf = (w: number, h: number, c: number, back?: number) => sharp({ create: { width: w, height: h, channels: 4, background: back === undefined ? { r: 0, g: 0, b: 0, alpha: 0 } : { r: back, g: back, b: back, alpha: 1 } } })
  .composite([{ input: { create: { width: Math.round(w / 2), height: Math.round(h / 2), channels: 4, background: { r: c, g: c, b: c, alpha: 1 } } }, left: Math.round(w / 4), top: Math.round(h / 4) }])
  .png().toBuffer();
const blackLogo = (w: number, h: number) => logoOf(w, h, 0);

async function pixel(png: Buffer, x: number, y: number) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * 4;
  return [data[i], data[i + 1], data[i + 2], data[i + 3]];
}

describe("email logo badge", () => {
  it("bakes the logo onto an opaque white rounded rectangle with padding", async () => {
    const png = await emailLogoBadge(await blackLogo(400, 100));
    const meta = await sharp(png).metadata();
    expect([meta.width, meta.height]).toEqual([360 + 64, 90 + 40]);
    expect(await pixel(png, 0, 0)).toEqual([0, 0, 0, 0]); // outside the rounded corner
    expect(await pixel(png, 10, Math.round(meta.height! / 2))).toEqual([255, 255, 255, 255]); // padding: opaque white
    expect(await pixel(png, 34, 22)).toEqual([255, 255, 255, 255]); // the logo's own transparent area: now white
    expect(await pixel(png, Math.round(meta.width! / 2), Math.round(meta.height! / 2))).toEqual([0, 0, 0, 255]); // the logo
  });

  it("fits tall and small logos into the same box", async () => {
    expect((await sharp(await emailLogoBadge(await blackLogo(100, 400))).metadata()).height).toBe(104 + 40);
    expect((await sharp(await emailLogoBadge(await blackLogo(36, 10))).metadata()).width).toBe(360 + 64);
  });

  it("puts a light (white) logo on a dark panel, and leaves a logo with its own solid background as it is", async () => {
    const white = await emailLogoBadge(await logoOf(400, 100, 255));
    expect(await pixel(white, 10, 65)).toEqual([0x1f, 0x1f, 0x23, 255]);
    expect(await pixel(white, 212, 65)).toEqual([255, 255, 255, 255]);
    const solid = await emailLogoBadge(await logoOf(400, 100, 0, 255));
    expect([(await sharp(solid).metadata()).width, await pixel(solid, 0, 0)]).toEqual([360, [255, 255, 255, 255]]);
  });

  it("the dark-mode copy turns black and grey light and keeps colours; a light logo gets its badge", async () => {
    const logo = await sharp({ create: { width: 400, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([
        { input: { create: { width: 100, height: 50, channels: 4, background: { r: 22, g: 163, b: 74, alpha: 1 } } }, left: 0, top: 25 },
        { input: { create: { width: 200, height: 50, channels: 4, background: { r: 10, g: 10, b: 10, alpha: 1 } } }, left: 150, top: 25 },
      ]).png().toBuffer();
    const dark = await emailLogoDarkCopy(logo);
    expect(await pixel(dark, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(await pixel(dark, 40, 45)).toEqual([22, 163, 74, 255]);
    expect(await pixel(dark, 220, 45)).toEqual([245, 245, 245, 255]);
    expect(await pixel(await emailLogoDarkCopy(await logoOf(400, 100, 255)), 10, 65)).toEqual([0x1f, 0x1f, 0x23, 255]);
  });

  it("reads only logo files in the public logo buckets of the project's own Storage", async () => {
    const q = (p: string) => parseEmailLogoQuery(new URLSearchParams({ p }));
    expect(q("branding/ag/sub/logo-1.png")).toEqual({ path: "branding/ag/sub/logo-1.png", kind: "badge" });
    expect(parseEmailLogoQuery(new URLSearchParams({ p: "media/sub/images/a.webp", t: "dark" }))).toEqual({ path: "media/sub/images/a.webp", kind: "dark" });
    expect(parseEmailLogoQuery(new URLSearchParams({ p: "media/sub/images/a.webp", t: "other" }))).toBeNull();
    for (const bad of ["library/sub/docs/a.png", "branding/../library/a.png", "branding/a.svg", "https://evil.test/a.png", "branding//a.png", ""]) expect(q(bad)).toBeNull();
    expect(emailLogoOriginal("branding/ag/logo 1.png", ENV)).toBe("https://proj.supabase.co/storage/v1/object/public/branding/ag/logo%201.png");
    expect(emailLogoOriginal("branding/ag/logo.png", {})).toBeNull();
  });

  it("fetches the original once and returns null for anything that isn't an image", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= ENV.NEXT_PUBLIC_SUPABASE_URL;
    const logo = await blackLogo(200, 50);
    const seen: string[] = [];
    const ok = (async (url: string) => (seen.push(url), new Response(new Uint8Array(logo)))) as unknown as typeof fetch;
    expect(await fetchEmailLogoImage("branding/ag/logo.png", "badge", ok)).toBeInstanceOf(Buffer);
    expect(seen[0]).toMatch(/\/storage\/v1\/object\/public\/branding\/ag\/logo\.png$/);
    expect(await fetchEmailLogoImage("branding/ag/logo.png", "dark", (async () => new Response("hello")) as unknown as typeof fetch)).toBeNull();
    expect(await fetchEmailLogoImage("branding/ag/logo.png", "badge", (async () => new Response("", { status: 404 })) as unknown as typeof fetch)).toBeNull();
  });
});

describe("email logo HTML", () => {
  it("shows a stored logo as its badge, without the HTML panel", () => {
    expect(emailLogoBadgeUrl(STORED, ENV)).toBe("https://crm.example.test/api/email/logo?p=branding%2Fag%2Fsub%2Flogo-1.png&v=1");
    const html = emailLogoHtml({ src: STORED, alt: "Get Paid", width: 180, maxHeight: 52 }, ENV);
    expect(html).toContain('src="https://crm.example.test/api/email/logo?p=branding%2Fag%2Fsub%2Flogo-1.png&amp;v=1"');
    expect(html).toContain("max-height:72px;max-width:212px");
    expect(html).not.toContain("bgcolor");
    // Mail apps that follow dark mode get the automatic dark-mode copy.
    expect(html).toContain('class="email-logo-dark-img" src="https://crm.example.test/api/email/logo?p=branding%2Fag%2Fsub%2Flogo-1.png&amp;t=dark&amp;v=1"');
    expect(emailLogoPreview(STORED, null, "", ENV)).toEqual({
      lightMode: "/api/email/logo?p=branding%2Fag%2Fsub%2Flogo-1.png&v=1",
      gmailDarkMode: "/api/email/logo?p=branding%2Fag%2Fsub%2Flogo-1.png&v=1",
      appleMailDarkMode: "/api/email/logo?p=branding%2Fag%2Fsub%2Flogo-1.png&t=dark&v=1",
    });
    expect(emailLogoPreview("https://cdn.other.test/l.png", "https://cdn.other.test/d.png", "", ENV)).toEqual({ lightMode: null, gmailDarkMode: null, appleMailDarkMode: "https://cdn.other.test/d.png" });
  });

  it("keeps the HTML panel for other logos, or without APP_URL", () => {
    expect(emailLogoBadgeUrl("https://cdn.other.test/logo.png", ENV)).toBeNull();
    expect(emailLogoBadgeUrl(STORED, { NEXT_PUBLIC_SUPABASE_URL: ENV.NEXT_PUBLIC_SUPABASE_URL })).toBeNull();
    expect(emailLogoBadgeUrl("https://proj.supabase.co/storage/v1/object/public/library/a/b.png", ENV)).toBeNull();
    expect(emailLogoHtml({ src: "https://cdn.other.test/logo.png", alt: "X", width: 180, maxHeight: 52 }, ENV)).toContain('bgcolor="#ffffff"');
  });

  it("an uploaded dark-mode logo wins over the automatic copy", () => {
    const html = emailLogoHtml({ src: STORED, darkSrc: "https://proj.supabase.co/storage/v1/object/public/branding/ag/logo-dark.png", alt: "X", width: 180, maxHeight: 52 }, ENV);
    expect(html).toContain("email-logo-swap");
    expect(html).toContain('class="email-logo-dark-img" src="https://proj.supabase.co/storage/v1/object/public/branding/ag/logo-dark.png"');
  });
});
