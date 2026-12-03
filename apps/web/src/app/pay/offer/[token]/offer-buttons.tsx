"use client";

import { useState } from "react";

/** "Yes" (posts once; a second tap can't charge twice anyway) and "No thanks". */
export function OfferButtons({ acceptUrl, declineUrl, yesLabel, color }: { acceptUrl: string; declineUrl: string; yesLabel: string; color: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <form method="post" action={acceptUrl} onSubmit={() => setBusy(true)} className="mt-6 space-y-3">
      <button
        type="submit"
        disabled={busy}
        style={{ backgroundColor: color }}
        className="w-full rounded-2xl px-5 py-4 text-lg font-bold text-white shadow-sm transition hover:opacity-90 disabled:opacity-60"
      >
        {busy ? "One moment…" : yesLabel}
      </button>
      <a href={declineUrl} className="block text-center text-sm text-black/50 underline hover:text-black/70">
        No thanks, I&apos;ll skip this
      </a>
    </form>
  );
}
