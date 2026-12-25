"use client";

import { Search } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

/**
 * The Members tab's search (docs/COMMUNITY.md "Members tab"): filters as they type (after a short pause), or straight away
 * on Enter; keeps the chip and sort, back to page 1.
 */
export function MemberSearch({ value, placeholder }: { value: string; placeholder: string }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const [text, setText] = useState(value);
  const [, start] = useTransition();
  const sent = useRef(value);

  // The address changed some other way (Clear search, a chip, back): show its search.
  useEffect(() => {
    if (value !== sent.current) {
      sent.current = value;
      setText(value);
    }
  }, [value]);

  const go = (raw: string) => {
    const q = raw.trim().slice(0, 60);
    if (q === sent.current) return;
    sent.current = q;
    const next = new URLSearchParams(params.toString());
    if (q) next.set("q", q);
    else next.delete("q");
    next.delete("page");
    const qs = next.toString();
    start(() => router.replace(qs ? `${path}?${qs}` : path, { scroll: false }));
  };

  useEffect(() => {
    const t = setTimeout(() => go(text), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the text changes
  }, [text]);

  return (
    <form
      className="relative min-w-0 flex-1"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        go(text);
      }}
    >
      <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
      <input
        name="q"
        type="search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        maxLength={60}
        className="h-11 w-full rounded-xl bg-white pr-3 pl-10 text-base ring-1 ring-black/10 outline-none focus:ring-black/30 sm:text-sm"
      />
    </form>
  );
}
