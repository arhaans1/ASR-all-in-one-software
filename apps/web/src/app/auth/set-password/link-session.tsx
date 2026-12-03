"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { adoptLinkSession } from "./actions";

/**
 * Emailed invite / password-reset links can arrive with the session in the address's #fragment
 * (which never reaches the server). This takes it, signs in, clears the address bar and reloads.
 */
export function LinkSession() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    if (!window.location.hash) return;
    window.history.replaceState(null, "", window.location.pathname);
    const desc = hash.get("error_description");
    if (desc) return setError(desc.replace(/\+/g, " "));
    const access = hash.get("access_token");
    const refresh = hash.get("refresh_token");
    if (!access || !refresh) return;
    void adoptLinkSession(access, refresh).then((r) => (r.ok ? router.refresh() : setError("This link is invalid or has expired.")));
  }, [router]);
  return error ? (
    <p role="alert" className="mt-6 rounded-lg bg-danger/10 px-3 py-2.5 text-sm text-danger">
      {error}
    </p>
  ) : null;
}
