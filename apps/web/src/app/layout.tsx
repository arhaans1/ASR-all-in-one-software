import { GeistSans } from "geist/font/sans";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import { ImpersonationBanner } from "@/components/impersonation-banner";
import { ThemedToaster } from "@/components/themed-toaster";
import { THEME_BOOT_SCRIPT } from "@/lib/theme";
import "./globals.css";

// The monospace font is only used for codes, keys and snippets, so it isn't preloaded: the browser fetches it
// when a page actually shows monospace text, instead of every first visit (checkout and published pages
// included) downloading another 70 KB before the page settles. Same file and fallbacks as geist/font/mono.
const GeistMono = localFont({
  src: "../../node_modules/geist/dist/fonts/geist-mono/GeistMono-Variable.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
  preload: false,
  adjustFontFallback: false,
  fallback: ["ui-monospace", "SFMono-Regular", "Roboto Mono", "Menlo", "Monaco", "Liberation Mono", "DejaVu Sans Mono", "Courier New", "monospace"],
});

export const metadata: Metadata = {
  title: { default: "ASR All-in-One", template: "%s · ASR All-in-One" },
  description: "CRM, pipelines and client workspaces for agencies",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f7f8" },
    { media: "(prefers-color-scheme: dark)", color: "#09090b" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`} suppressHydrationWarning>
      <head>
        {/* The saved light/dark choice, applied before the first paint (no flash). */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body className="min-h-screen font-sans antialiased">
        <ImpersonationBanner />
        {children}
        <ThemedToaster />
      </body>
    </html>
  );
}
