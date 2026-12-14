"use client";

import { Bell, Bot, CalendarDays, Mail, ShieldCheck, UserRound, type LucideIcon } from "lucide-react";
import { useLinkStatus } from "next/link";
import { IntentLink as Link } from "@/components/intent-link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/components/ui/cn";

const SECTIONS: { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/account", label: "Profile", icon: UserRound },
  { href: "/account/email", label: "Email", icon: Mail },
  { href: "/account/calendar", label: "Calendar", icon: CalendarDays },
  { href: "/account/notifications", label: "Notifications", icon: Bell },
  { href: "/account/security", label: "Sign-in & security", icon: ShieldCheck },
  { href: "/account/apps", label: "Connected AI apps", icon: Bot },
];

/**
 * My profile's sections: a list down the left on a computer, a row that scrolls sideways on a phone (the open one
 * scrolled into view). The clicked section lights up at once while it loads.
 */
export function AccountNav() {
  const path = usePathname();
  const [clicked, setClicked] = useState<string | null>(null);
  const row = useRef<HTMLElement>(null);
  useEffect(() => setClicked(null), [path]);
  useEffect(() => {
    const el = row.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (el && row.current && row.current.scrollWidth > row.current.clientWidth) el.scrollIntoView({ block: "nearest", inline: "center" });
  }, [path]);
  return (
    <nav
      ref={row}
      aria-label="My profile"
      className="no-scrollbar -mx-4 flex gap-1 overflow-x-auto border-b border-line px-4 pb-2 sm:-mx-6 sm:px-6 lg:sticky lg:top-8 lg:mx-0 lg:flex-col lg:self-start lg:overflow-visible lg:border-0 lg:px-0 lg:pb-0"
    >
      {SECTIONS.map(({ href, label, icon: Icon }) => {
        const current = path === href;
        const on = clicked ? clicked === href : current;
        return (
          <Link
            key={href}
            href={href}
            onClick={() => setClicked(href)}
            aria-current={current ? "page" : undefined}
            className={cn(
              "inline-flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors",
              on ? "bg-brand-soft text-brand" : "text-muted hover:bg-surface-muted hover:text-ink",
            )}
          >
            <Icon className="size-4 shrink-0" aria-hidden />
            {label}
            <Pending />
          </Link>
        );
      })}
    </nav>
  );
}

function Pending() {
  const { pending } = useLinkStatus();
  return pending ? <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-brand" /> : null;
}
