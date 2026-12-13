"use client";
import { useEffect } from "react";
import { LAST_WORKSPACE_COOKIE } from "@/lib/app-brand-cookie";

/**
 * Remembers in this browser the agency or client account last open (its path only), so My profile can offer
 * "Back to <account>" (docs/ARCHITECTURE.md "My profile").
 */
export function RememberWorkspace({ href }: { href: string }) {
  useEffect(() => {
    try {
      const secure = location.protocol === "https:" ? "; secure" : "";
      document.cookie = `${LAST_WORKSPACE_COOKIE}=${encodeURIComponent(href)}; path=/; max-age=2592000; samesite=lax${secure}`;
    } catch {
      // cookies blocked: My profile shows the usual menu
    }
  }, [href]);
  return null;
}
