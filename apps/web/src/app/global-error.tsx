"use client";

import * as Sentry from "@sentry/nextjs";
import { useEffect } from "react";

/** The digest a busy database's errors carry (DATABASE_BUSY_DIGEST in @asr/db, which can't be imported in the browser). */
const BUSY = "DATABASE_BUSY";

/** Last-resort error screen (the root layout itself failed); reports the error to Sentry. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);
  const busy = error.digest === BUSY;
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", display: "grid", placeItems: "center", minHeight: "100vh", margin: 0, background: "#f6f6f8", color: "#0b0b10" }}>
        <div style={{ textAlign: "center", padding: 24 }}>
          <h1 style={{ fontSize: 20, marginBottom: 8 }}>{busy ? "The app is busy right now" : "Something went wrong"}</h1>
          <p style={{ color: "#555", marginBottom: 16 }}>{busy ? "Please try again in a few seconds." : "We've been notified. Please try again."}</p>
          <button onClick={busy ? () => window.location.reload() : reset} style={{ background: "#2563eb", color: "#fff", border: 0, borderRadius: 10, padding: "10px 18px", fontWeight: 600, cursor: "pointer" }}>
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
