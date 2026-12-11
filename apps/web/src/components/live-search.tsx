"use client";

import { Search } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Input } from "@/components/ui";

/**
 * A search box that filters as you type (300 ms after the last key), keeping the rest of the address (`hidden`, e.g.
 * the open list, filters and tag on Contacts) and going back to the first page. Enter still searches straight away.
 */
export function LiveSearch({
  q,
  hidden,
  placeholder = "Search name, email, phone or company",
  label = "Search contacts",
}: {
  q: string;
  hidden: Record<string, string>;
  placeholder?: string;
  label?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [value, setValue] = useState(q);
  const [, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sent = useRef(q);

  // Back / forward or a cleared filter: show the address's search again.
  useEffect(() => {
    if (q !== sent.current) {
      sent.current = q;
      setValue(q);
    }
  }, [q]);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const go = (text: string) => {
    if (timer.current) clearTimeout(timer.current);
    const term = text.trim();
    if (term === sent.current.trim()) return;
    sent.current = term;
    const params = new URLSearchParams(hidden);
    if (term) params.set("q", term);
    const s = params.toString();
    start(() => router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false }));
  };

  return (
    <form
      className="relative min-w-0 grow basis-full sm:max-w-md sm:basis-64"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        go(value);
      }}
    >
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
      <Input
        name="q"
        type="search"
        value={value}
        onChange={(e) => {
          const text = e.target.value;
          setValue(text);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => go(text), 300);
        }}
        placeholder={placeholder}
        className="pl-9"
        aria-label={label}
      />
    </form>
  );
}
