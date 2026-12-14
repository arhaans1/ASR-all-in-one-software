"use client";

import { IntentLink as Link } from "@/components/intent-link";
import { useEffect, useState } from "react";
import { adoptLinkSession } from "../set-password/actions";

/** Takes the session from the #fragment, signs in, clears the address bar and opens `next`. */
export function AdoptLink({ next }: { next: string }) {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    const desc = hash.get("error_description");
    if (desc) return setError(desc.replace(/\+/g, " "));
    const access = hash.get("access_token");
    const refresh = hash.get("refresh_token");
    if (!access || !refresh) return setError("This sign-in link is invalid or has expired.");
    const type = hash.get("type");
    void adoptLinkSession(access, refresh).then((r) => {
      if (!r.ok) return setError("This sign-in link is invalid or has expired.");
      // A full load, so the new session cookies are used everywhere.
      window.location.replace(type === "invite" || type === "recovery" ? "/auth/set-password" : next);
    });
  }, [next]);
  if (!error) return <p className="text-sm text-muted">Signing you in…</p>;
  return (
    <>
      <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2.5 text-sm text-danger">
        {error}
      </p>
      <p className="mt-6 text-sm">
        <Link href={`/login?mode=link${next !== "/" ? `&next=${encodeURIComponent(next)}` : ""}`} className="font-medium text-brand hover:underline">
          Email me a new sign-in link
        </Link>
      </p>
    </>
  );
}
