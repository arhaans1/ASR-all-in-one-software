/**
 * The installed app's branding (docs/ARCHITECTURE.md "Installed app branding"): the name under the icon, the icon,
 * splash screen and favicon, and the theme colour. Each agency's team and its client accounts get the agency's logo,
 * name and brand colour; an agency without a logo, and the screens outside any agency (sign-in, workspaces), get the
 * platform's own branding (ASR Media Pro). Only branding changes; clients' published pages, forms, booking and
 * checkout pages carry none of it. Pure: safe anywhere. The icons are drawn by app-icon.ts (GET /api/app-icon).
 */

import { DEFAULT_BRAND_COLOR } from "./branding";

type Env = Record<string, string | undefined>;
const serverEnv = (): Env => (typeof process === "undefined" ? {} : process.env);

export type AppBrand = {
  /** Shown under the icon and on the splash screen. */
  name: string;
  /** Storage path of the logo ("branding/<agency>/logo-….png"), or null for the built-in icon. */
  logoPath: string | null;
  /** #rrggbb: the app's theme and splash background. */
  color: string;
};

export type AppIconKind = "favicon" | "192" | "512" | "maskable" | "apple";

const HEX = /^#[0-9a-f]{6}$/i;
const LOGO_PATH = /^(branding|media)\/[A-Za-z0-9][A-Za-z0-9._/-]{0,400}\.(png|jpe?g|webp)$/i;
/** The app's own default colour (the same --brand the screens use when an agency has saved none). */
export const APP_BRAND_DEFAULT_COLOR = DEFAULT_BRAND_COLOR;
/** ASR Media Pro's logo (its agency logo in Agency settings); APP_BRAND_LOGO_PATH overrides it. */
const PLATFORM_LOGO_PATH = "branding/fd0d9f97-02c7-4c59-9c75-62238ebedd3a/logo-e9c551d4-3daf-42cc-9568-a611f072b155.png";

const isLogoPath = (p: string | null | undefined): p is string => !!p && LOGO_PATH.test(p) && !p.includes("..") && !p.includes("//");

/** A plain one-line name: no control characters, at most 40 characters. */
export function cleanAppName(name: string | null | undefined): string {
  return (name ?? "")
    .replace(/[\u0000-\u001f\u007f<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
}

/** The platform's own branding: ASR Media Pro (APP_BRAND_NAME, APP_BRAND_LOGO_PATH and APP_BRAND_COLOR override it). */
export function platformAppBrand(env: Env = serverEnv()): AppBrand {
  const logo = env.APP_BRAND_LOGO_PATH?.trim();
  const color = env.APP_BRAND_COLOR?.trim();
  return {
    name: cleanAppName(env.APP_BRAND_NAME) || "ASR Media Pro",
    logoPath: logo === "none" ? null : isLogoPath(logo) ? logo : PLATFORM_LOGO_PATH,
    color: color && HEX.test(color) ? color.toLowerCase() : APP_BRAND_DEFAULT_COLOR,
  };
}

/** The Storage path of a logo in the project's public Storage, from its public link; null for anything else. */
export function logoStoragePath(url: string | null | undefined, env: Env = serverEnv()): string | null {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  const u = (url ?? "").trim();
  if (!base || !u) return null;
  const prefix = `${base}/storage/v1/object/public/`;
  if (!u.startsWith(prefix)) return null;
  try {
    const path = decodeURIComponent(u.slice(prefix.length).split(/[?#]/)[0]!);
    return isLogoPath(path) ? path : null;
  } catch {
    return null;
  }
}

/**
 * An agency's installed-app branding: its name, logo and brand colour. Without a logo (in the project's Storage) it's
 * the platform's branding, so an icon never shows one name with another's logo.
 */
export function agencyAppBrand(agency: { name: string; branding?: Record<string, unknown> | null }, env: Env = serverEnv()): AppBrand {
  const b = agency.branding ?? {};
  const logoPath = logoStoragePath(typeof b.logoUrl === "string" ? b.logoUrl : null, env);
  const platform = platformAppBrand(env);
  if (!logoPath) return platform;
  const color = typeof b.primaryColor === "string" && HEX.test(b.primaryColor) ? b.primaryColor.toLowerCase() : platform.color;
  return { name: cleanAppName(agency.name) || platform.name, logoPath, color };
}

const BUILT_IN: Record<AppIconKind, string> = {
  favicon: "/icon-192.png",
  "192": "/icon-192.png",
  "512": "/icon-512.png",
  maskable: "/icon-maskable-512.png",
  apple: "/apple-touch-icon.png",
};

/** Bump when the icons' drawing changes, so phones and the CDN fetch the new ones. */
export const APP_ICON_VERSION = "1";

/** The app path of one of the brand's icons (GET /api/app-icon), or the built-in icon when there's no logo. */
export function appIconPath(brand: AppBrand, kind: AppIconKind): string {
  if (!brand.logoPath) return BUILT_IN[kind];
  const q = new URLSearchParams({ p: brand.logoPath, k: kind, c: brand.color.slice(1), v: APP_ICON_VERSION });
  return `/api/app-icon?${q}`;
}

/** The icon link's query read back, or null when it isn't a logo in an allowed bucket or a known size. */
export function parseAppIconQuery(params: URLSearchParams): { path: string; kind: AppIconKind; color: string } | null {
  const p = params.get("p") ?? "";
  const k = params.get("k") ?? "";
  if (!isLogoPath(p) || !(k in BUILT_IN)) return null;
  const c = `#${params.get("c") ?? ""}`;
  return { path: p, kind: k as AppIconKind, color: HEX.test(c) ? c.toLowerCase() : APP_BRAND_DEFAULT_COLOR };
}

/** The built-in icon for a size (when a logo can't be read). */
export const builtInAppIcon = (kind: AppIconKind) => BUILT_IN[kind];

/** The manifest's link for a brand: the platform's is the plain /app.webmanifest. */
export function appManifestPath(brand: AppBrand, env: Env = serverEnv()): string {
  const platform = platformAppBrand(env);
  if (brand.name === platform.name && brand.logoPath === platform.logoPath && brand.color === platform.color) return "/app.webmanifest";
  const q = new URLSearchParams({ n: brand.name, c: brand.color.slice(1), ...(brand.logoPath ? { p: brand.logoPath } : {}), v: APP_ICON_VERSION });
  return `/app.webmanifest?${q}`;
}

/** The brand a manifest link asks for (see appManifestPath); anything unreadable is the platform's branding. */
export function parseAppManifestQuery(params: URLSearchParams, env: Env = serverEnv()): AppBrand {
  const platform = platformAppBrand(env);
  const name = cleanAppName(params.get("n"));
  const p = params.get("p");
  const c = `#${params.get("c") ?? ""}`;
  if (!name || !isLogoPath(p)) return platform;
  return { name, logoPath: p, color: HEX.test(c) ? c.toLowerCase() : platform.color };
}

/** A name short enough to fit under a phone icon (about 12 characters): the first words that fit. */
export function appShortName(name: string): string {
  if (name.length <= 12) return name;
  let out = "";
  for (const w of name.split(" ")) {
    const next = out ? `${out} ${w}` : w;
    if (next.length > 12) break;
    out = next;
  }
  return out || name.slice(0, 12);
}

/**
 * The web app manifest: the brand's name under the icon, its colour behind the splash screen and in the title bar, and
 * its icons (the maskable one keeps the logo inside Android's safe zone). One app per address (id "/"), so an app
 * already installed picks up a new logo or colour.
 */
export function appManifest(brand: AppBrand) {
  return {
    id: "/",
    name: brand.name,
    short_name: appShortName(brand.name),
    description: `${brand.name}: CRM, pipelines and client workspaces`,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: brand.color,
    theme_color: brand.color,
    icons: [
      { src: appIconPath(brand, "192"), sizes: "192x192", type: "image/png", purpose: "any" },
      { src: appIconPath(brand, "512"), sizes: "512x512", type: "image/png", purpose: "any" },
      { src: appIconPath(brand, "maskable"), sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
