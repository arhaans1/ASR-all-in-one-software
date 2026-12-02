import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { ThemedToaster } from "@/components/themed-toaster";
import { THEME_BOOT_SCRIPT } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "ASR All-in-One", template: "%s · ASR All-in-One" },
  description: "CRM, pipelines and client workspaces for agencies",
  // Google Search Console / OAuth brand verification for the app's domain.
  verification: { google: "5d3TLpawoRF80Zjr4NXrDXZwz5ITilxBSNy16xDiI-I" },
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
        {children}
        <ThemedToaster />
      </body>
    </html>
  );
}
