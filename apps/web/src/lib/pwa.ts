/**
 * Web app manifests, so people can "Add to Home Screen" / install the app on a phone or desktop.
 * The team app opens at "/"; each client's student portal opens on its own course page.
 */
import { appIconPath, appManifestPath, appShortName, platformAppBrand, type AppBrand } from "@asr/core";
import type { Metadata, Viewport } from "next";

/**
 * Install + icon tags for the team app (sign-in, agency and client-account screens) in a brand's name, logo and colour
 * (docs/ARCHITECTURE.md "Installed app branding"): the favicon, the iPhone home-screen icon and the manifest (Android's
 * icon, name and splash screen). Not on the root layout: clients' published pages, forms, booking and checkout pages
 * must carry no agency or ASR branding.
 */
export function appMetadataFor(brand: AppBrand): Metadata {
  return {
    manifest: appManifestPath(brand),
    icons: {
      icon: [
        { url: appIconPath(brand, "favicon"), sizes: "64x64", type: "image/png" },
        { url: appIconPath(brand, "192"), sizes: "192x192", type: "image/png" },
      ],
      apple: { url: appIconPath(brand, "apple"), sizes: "180x180", type: "image/png" },
    },
    appleWebApp: { capable: true, title: appShortName(brand.name), statusBarStyle: "default" },
  };
}

/** The manifest link's query for a brand ("" for the platform's own), as RememberAppBrand stores it. */
export function appBrandQuery(brand: AppBrand): string {
  const path = appManifestPath(brand);
  return path.includes("?") ? path.slice(path.indexOf("?") + 1) : "";
}

/** The platform's own branding (ASR Media Pro), for screens outside any agency. */
export const appMetadata: Metadata = appMetadataFor(platformAppBrand());

/**
 * The team app's viewport: edge to edge (viewport-fit=cover) so the installed app can use the whole screen; the
 * shell pads for the notch and home indicator with env(safe-area-inset-*) in standalone mode (globals.css).
 */
export const appViewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f7f8" },
    { media: "(prefers-color-scheme: dark)", color: "#09090b" },
  ],
};

const icons = (prefix: string) => [
  { src: `/${prefix}-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
  { src: `/${prefix}-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
  { src: `/${prefix}-maskable-512.png`, sizes: "512x512", type: "image/png", purpose: "maskable" },
];

/** `icon`: "icon" (ASR) for the team app, "learn" (plain graduation cap, no ASR branding) for student portals. */
export function manifest(opts: { id: string; name: string; shortName: string; startUrl: string; scope: string; description: string; icon: "icon" | "learn" }) {
  return {
    id: opts.id,
    name: opts.name,
    short_name: opts.shortName,
    description: opts.description,
    start_url: opts.startUrl,
    scope: opts.scope,
    display: "standalone",
    background_color: "#f7f7f8",
    theme_color: "#2563eb",
    icons: icons(opts.icon),
  };
}

export function manifestResponse(body: object) {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/manifest+json", "cache-control": "public, max-age=3600" },
  });
}
