"use client";
import { useEffect } from "react";
import { APP_BRAND_COOKIE } from "@/lib/app-brand-cookie";

/**
 * Remembers in this browser which agency's branding the installed app carries (the manifest link's query: name,
 * colour and logo path, nothing private), so signing in again shows the same app icon and name instead of the
 * platform's. Empty for the platform's own branding.
 */
export function RememberAppBrand({ value }: { value: string }) {
  useEffect(() => {
    try {
      const secure = location.protocol === "https:" ? "; secure" : "";
      document.cookie = value
        ? `${APP_BRAND_COOKIE}=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax${secure}`
        : `${APP_BRAND_COOKIE}=; path=/; max-age=0`;
    } catch {
      // cookies blocked: sign-in shows the platform's branding
    }
  }, [value]);
  return null;
}
