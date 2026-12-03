"use client";

import { useEffect } from "react";

/**
 * If an invite / password-reset link landed on the sign-in page (Supabase falls back to the site
 * address when the link's own address isn't on its allow list), send it on to /auth/set-password
 * with its #fragment so the session can be taken there.
 */
export function ForwardLinkHash() {
  useEffect(() => {
    const h = window.location.hash;
    if (/[#&]access_token=/.test(h) && /[#&]refresh_token=/.test(h)) {
      window.location.replace(`/auth/set-password${h}`);
    }
  }, []);
  return null;
}
