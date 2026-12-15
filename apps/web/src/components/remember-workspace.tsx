"use client";
import { useEffect } from "react";
import { LAST_WORKSPACE_COOKIE } from "@/lib/app-brand-cookie";
import { rememberAccountAction } from "@/app/switcher-actions";

/**
 * Remembers in this browser the agency or client account last open (its path only), so My profile can offer
 * "Back to <account>" (docs/ARCHITECTURE.md "My profile"). `accountId`: a client account to add to the person's Recent
 * list in the account switcher (saved to their preferences; only when it isn't already the latest there).
 */
export function RememberWorkspace({ href, accountId = null }: { href: string; accountId?: string | null }) {
  useEffect(() => {
    if (accountId) rememberAccountAction(accountId).catch(() => undefined);
  }, [accountId]);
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
