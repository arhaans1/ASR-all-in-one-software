"use client";

import { Plus, X } from "lucide-react";
import { useState } from "react";

const input =
  "w-full min-w-0 rounded-xl border border-black/10 bg-white px-3.5 py-2.5 text-base font-normal outline-none focus:border-black/30";

/**
 * My profile → Links (docs/COMMUNITY.md "Members tab"): up to `max` web addresses (website, Instagram, LinkedIn…), each
 * sent as "links". Empty boxes are ignored when saving.
 */
export function LinksField({ initial, max, color }: { initial: string[]; max: number; color: string }) {
  const [links, setLinks] = useState<{ key: number; value: string }[]>(() =>
    (initial.length ? initial : [""]).slice(0, max).map((value, key) => ({ key, value })),
  );
  const [next, setNext] = useState(links.length);
  return (
    <fieldset data-testid="profile-links">
      <legend className="text-sm font-medium">Links</legend>
      <p className="text-[13px] text-[var(--muted)]">Your website or social pages, up to {max}.</p>
      <ul className="mt-1.5 space-y-2">
        {links.map((l, i) => (
          <li key={l.key} className="flex items-center gap-2">
            <input
              name="links"
              type="text"
              inputMode="url"
              maxLength={300}
              aria-label={`Link ${i + 1}`}
              defaultValue={l.value}
              placeholder={i === 0 ? "instagram.com/yourname" : "yourwebsite.com"}
              className={input}
            />
            {links.length > 1 ? (
              <button
                type="button"
                aria-label={`Remove link ${i + 1}`}
                onClick={() => setLinks((all) => all.filter((x) => x.key !== l.key))}
                className="flex size-11 shrink-0 items-center justify-center rounded-xl text-[var(--muted)] hover:bg-black/[0.05] hover:text-black"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {links.length < max ? (
        <button
          type="button"
          data-add-link
          onClick={() => {
            setLinks((all) => [...all, { key: next, value: "" }]);
            setNext((n) => n + 1);
          }}
          className="mt-2 inline-flex h-11 items-center gap-1.5 rounded-xl px-2 text-sm font-semibold"
          style={{ color: "var(--primary-ink)" }}
        >
          <Plus className="size-4" aria-hidden="true" /> Add a link
        </button>
      ) : null}
    </fieldset>
  );
}
