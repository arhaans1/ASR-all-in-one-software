import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  agencyAppBrand,
  appIconPath,
  appManifest,
  appManifestPath,
  appShortName,
  logoStoragePath,
  parseAppIconQuery,
  parseAppManifestQuery,
  platformAppBrand,
} from "../src/app-brand";
import { APP_ICON_SPECS, appIconImage, fetchAppIcon } from "../src/app-icon";

// The installed app's branding: an agency's logo, name and colour for its team and client accounts; ASR Media Pro's
// otherwise.
const ENV = { NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co" };
const LOGO = "https://proj.supabase.co/storage/v1/object/public/branding/ag/logo-1.png";
const search = (path: string) => new URL(path, "https://crm.example.test").searchParams;

describe("app brand", () => {
  it("is ASR Media Pro's own branding outside any agency", () => {
    const b = platformAppBrand(ENV);
    expect(b.name).toBe("ASR Media Pro");
    expect(b.color).toBe("#2563eb");
    expect(b.logoPath).toMatch(/^branding\/.+\.png$/);
    expect(platformAppBrand({ APP_BRAND_LOGO_PATH: "none" }).logoPath).toBeNull();
    expect(platformAppBrand({ APP_BRAND_LOGO_PATH: "branding/x/y.png", APP_BRAND_COLOR: "#112233" })).toMatchObject({ logoPath: "branding/x/y.png", color: "#112233" });
  });

  it("uses an agency's logo, name and colour, and the platform's branding when it has no logo", () => {
    expect(agencyAppBrand({ name: "Acme Growth", branding: { logoUrl: LOGO, primaryColor: "#FF6600" } }, ENV)).toEqual({ name: "Acme Growth", logoPath: "branding/ag/logo-1.png", color: "#ff6600" });
    expect(agencyAppBrand({ name: "Acme", branding: { logoUrl: LOGO } }, ENV).color).toBe("#2563eb");
    expect(agencyAppBrand({ name: "Acme", branding: { primaryColor: "#ff6600" } }, ENV)).toEqual(platformAppBrand(ENV));
    // Only logos in the project's own Storage.
    expect(agencyAppBrand({ name: "Acme", branding: { logoUrl: "https://evil.test/logo.png" } }, ENV)).toEqual(platformAppBrand(ENV));
    expect(logoStoragePath("https://proj.supabase.co/storage/v1/object/public/branding/../x.png", ENV)).toBeNull();
  });

  it("links the icon route, and reads only logo files back", () => {
    const brand = agencyAppBrand({ name: "Acme", branding: { logoUrl: LOGO, primaryColor: "#ff6600" } }, ENV);
    expect(parseAppIconQuery(search(appIconPath(brand, "maskable")))).toEqual({ path: "branding/ag/logo-1.png", kind: "maskable", color: "#ff6600" });
    expect(parseAppIconQuery(search("/api/app-icon?p=secrets/x.png&k=192"))).toBeNull();
    expect(parseAppIconQuery(search("/api/app-icon?p=branding/a/b.png&k=huge"))).toBeNull();
    expect(appIconPath({ ...brand, logoPath: null }, "apple")).toBe("/apple-touch-icon.png");
  });

  it("round-trips a brand through the manifest link and builds the manifest", () => {
    const brand = agencyAppBrand({ name: "Acme Growth Partners", branding: { logoUrl: LOGO, primaryColor: "#ff6600" } }, ENV);
    expect(parseAppManifestQuery(search(appManifestPath(brand, ENV)), ENV)).toEqual(brand);
    expect(appManifestPath(platformAppBrand(ENV), ENV)).toBe("/app.webmanifest");
    expect(parseAppManifestQuery(search("/app.webmanifest"), ENV)).toEqual(platformAppBrand(ENV));
    expect(parseAppManifestQuery(search("/app.webmanifest?n=%3Cscript%3EX&p=branding/a/b.png&c=zzz"), ENV)).toEqual({ name: "scriptX", logoPath: "branding/a/b.png", color: "#2563eb" });

    const m = appManifest(brand);
    expect(m).toMatchObject({ id: "/", name: "Acme Growth Partners", short_name: "Acme Growth", start_url: "/", display: "standalone", theme_color: "#ff6600", background_color: "#ff6600" });
    expect(m.icons.map((i) => i.purpose)).toEqual(["any", "any", "maskable"]);
    expect(m.icons[2]!.src).toContain("k=maskable");
    expect(appShortName("Supercalifragilistic Media")).toBe("Supercalifra");
  });
});

/** A one-colour square "logo" on a transparent background, or on its own solid background. */
const logoOf = (w: number, h: number, c: [number, number, number], back?: [number, number, number]) =>
  sharp({ create: { width: w, height: h, channels: 4, background: back ? { r: back[0], g: back[1], b: back[2], alpha: 1 } : { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: { create: { width: w / 2, height: h / 2, channels: 4, background: { r: c[0], g: c[1], b: c[2], alpha: 1 } } }, left: w / 4, top: h / 4 }])
    .png()
    .toBuffer();

async function pixel(png: Buffer, x: number, y: number) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * 4;
  return [data[i], data[i + 1], data[i + 2], data[i + 3]];
}

describe("app icons", () => {
  it("draws every size as a square", async () => {
    const logo = await logoOf(400, 100, [0, 0, 0]);
    for (const [kind, spec] of Object.entries(APP_ICON_SPECS)) {
      const meta = await sharp(await appIconImage(logo, kind as keyof typeof APP_ICON_SPECS, "#2563eb")).metadata();
      expect([meta.width, meta.height]).toEqual([spec.size, spec.size]);
    }
  });

  it("puts a dark logo on white, a light one on the brand colour, and keeps a logo's own background", async () => {
    const dark = await appIconImage(await logoOf(200, 200, [0, 0, 0]), "512", "#ff6600");
    expect(await pixel(dark, 0, 0)).toEqual([0, 0, 0, 0]); // rounded corner
    expect(await pixel(dark, 256, 60)).toEqual([255, 255, 255, 255]);
    expect(await pixel(dark, 256, 256)).toEqual([0, 0, 0, 255]);
    const light = await appIconImage(await logoOf(200, 200, [255, 255, 255]), "512", "#ff6600");
    expect(await pixel(light, 256, 60)).toEqual([255, 102, 0, 255]);
    const own = await appIconImage(await logoOf(200, 200, [255, 255, 255], [10, 40, 90]), "apple", "#ff6600");
    expect(await pixel(own, 0, 0)).toEqual([10, 40, 90, 255]); // full-bleed for iOS
  });

  it("keeps a maskable icon's logo inside the middle 80% circle and fills the whole square", async () => {
    const png = await appIconImage(await logoOf(400, 400, [0, 0, 0], [0, 0, 0]), "maskable", "#2563eb");
    expect(await pixel(png, 0, 0)).toEqual([0, 0, 0, 255]);
    const wide = await appIconImage(await logoOf(400, 100, [0, 0, 0]), "maskable", "#2563eb");
    // The logo's left edge sits inside the safe circle (radius 0.4 of 512 around the centre).
    expect(await pixel(wide, 256 - 205, 256)).toEqual([255, 255, 255, 255]);
  });

  it("reads only the project's Storage and returns null when the logo can't be read", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = ENV.NEXT_PUBLIC_SUPABASE_URL;
    const seen: string[] = [];
    const ok = (async (url: string) => {
      seen.push(url);
      return new Response(new Uint8Array(await logoOf(100, 100, [0, 0, 0])));
    }) as unknown as typeof fetch;
    expect((await sharp((await fetchAppIcon("branding/ag/logo-1.png", "192", "#2563eb", ok))!).metadata()).width).toBe(192);
    expect(seen).toEqual(["https://proj.supabase.co/storage/v1/object/public/branding/ag/logo-1.png"]);
    const missing = (async () => new Response("no", { status: 404 })) as unknown as typeof fetch;
    expect(await fetchAppIcon("branding/ag/logo-1.png", "192", "#2563eb", missing)).toBeNull();
  });
});
