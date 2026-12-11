import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { emailLogoBadgeUrl, emailLogoHtml } from "../src/email-footer";
import { emailLogoBadge, emailLogoOriginal, fetchEmailLogoBadge, parseEmailLogoQuery } from "../src/email-logo-image";

// Email logos in dark mode: a stored logo is shown as a badge (the logo baked onto white inside the image), which
// Gmail's dark mode can't darken.
const ENV = { APP_URL: "https://crm.example.test", NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co" };
const STORED = "https://proj.supabase.co/storage/v1/object/public/branding/ag/sub/logo-1.png";

/** A black "logo" on a transparent background, like Yash's. */
const blackLogo = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite([{ input: { create: { width: Math.round(w / 2), height: Math.round(h / 2), channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }, left: Math.round(w / 4), top: Math.round(h / 4) }])
  .png().toBuffer();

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

  it("reads only logo files in the public logo buckets of the project's own Storage", async () => {
    const q = (p: string) => parseEmailLogoQuery(new URLSearchParams({ p }));
    expect(q("branding/ag/sub/logo-1.png")).toBe("branding/ag/sub/logo-1.png");
    expect(q("media/sub/images/a.webp")).toBe("media/sub/images/a.webp");
    for (const bad of ["library/sub/docs/a.png", "branding/../library/a.png", "branding/a.svg", "https://evil.test/a.png", "branding//a.png", ""]) expect(q(bad)).toBeNull();
    expect(emailLogoOriginal("branding/ag/logo 1.png", ENV)).toBe("https://proj.supabase.co/storage/v1/object/public/branding/ag/logo%201.png");
    expect(emailLogoOriginal("branding/ag/logo.png", {})).toBeNull();
  });

  it("fetches the original once and returns null for anything that isn't an image", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= ENV.NEXT_PUBLIC_SUPABASE_URL;
    const logo = await blackLogo(200, 50);
    const seen: string[] = [];
    const ok = (async (url: string) => (seen.push(url), new Response(new Uint8Array(logo)))) as unknown as typeof fetch;
    expect(await fetchEmailLogoBadge("branding/ag/logo.png", ok)).toBeInstanceOf(Buffer);
    expect(seen[0]).toMatch(/\/storage\/v1\/object\/public\/branding\/ag\/logo\.png$/);
    expect(await fetchEmailLogoBadge("branding/ag/logo.png", (async () => new Response("hello")) as unknown as typeof fetch)).toBeNull();
    expect(await fetchEmailLogoBadge("branding/ag/logo.png", (async () => new Response("", { status: 404 })) as unknown as typeof fetch)).toBeNull();
  });
});

describe("email logo HTML", () => {
  it("shows a stored logo as its badge, without the HTML panel", () => {
    expect(emailLogoBadgeUrl(STORED, ENV)).toBe("https://crm.example.test/api/email/logo?p=branding%2Fag%2Fsub%2Flogo-1.png&v=1");
    const html = emailLogoHtml({ src: STORED, alt: "Get Paid", width: 180, maxHeight: 52 }, ENV);
    expect(html).toContain('src="https://crm.example.test/api/email/logo?p=branding%2Fag%2Fsub%2Flogo-1.png&amp;v=1"');
    expect(html).toContain("max-height:72px;max-width:212px");
    expect(html).not.toContain("bgcolor");
  });

  it("keeps the HTML panel for other logos, or without APP_URL", () => {
    expect(emailLogoBadgeUrl("https://cdn.other.test/logo.png", ENV)).toBeNull();
    expect(emailLogoBadgeUrl(STORED, { NEXT_PUBLIC_SUPABASE_URL: ENV.NEXT_PUBLIC_SUPABASE_URL })).toBeNull();
    expect(emailLogoBadgeUrl("https://proj.supabase.co/storage/v1/object/public/library/a/b.png", ENV)).toBeNull();
    expect(emailLogoHtml({ src: "https://cdn.other.test/logo.png", alt: "X", width: 180, maxHeight: 52 }, ENV)).toContain('bgcolor="#ffffff"');
  });

  it("still swaps in the dark-mode logo where the mail app supports it", () => {
    const html = emailLogoHtml({ src: STORED, darkSrc: "https://proj.supabase.co/storage/v1/object/public/branding/ag/logo-dark.png", alt: "X", width: 180, maxHeight: 52 }, ENV);
    expect(html).toContain("email-logo-swap");
    expect(html).toContain('class="email-logo-dark-img" src="https://proj.supabase.co/storage/v1/object/public/branding/ag/logo-dark.png"');
  });
});
