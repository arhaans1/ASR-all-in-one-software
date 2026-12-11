/**
 * Web app manifests, so people can "Add to Home Screen" / install the app on a phone or desktop.
 * The team app opens at "/"; each client's student portal opens on its own course page.
 */
import type { Metadata, Viewport } from "next";

/**
 * Install + icon tags for the team app (sign-in, agency and client-account screens). Not on the root
 * layout: clients' published pages, forms, booking and checkout pages must not carry ASR branding.
 */
export const appMetadata: Metadata = {
  manifest: "/app.webmanifest",
  icons: { icon: [{ url: "/icon.svg", type: "image/svg+xml" }, { url: "/icon-192.png", sizes: "192x192" }], apple: "/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "ASR", statusBarStyle: "default" },
};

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
