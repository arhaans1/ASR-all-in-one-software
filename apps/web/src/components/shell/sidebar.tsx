"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ExternalLink, Loader2, Lock, Menu, X } from "lucide-react";
import { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { IntentLink } from "../intent-link";
import { useNavPending } from "../nav-feedback";
import { useRouteWarmup } from "../route-warm";
import { cn } from "../ui/cn";
import { HELP_CHAT_EVENT } from "../support/help-chat-event";
import { NAV_ICONS, type NavItem, type NavSection } from "./icons";

function NavList({ sections, onNavigate }: { sections: NavSection[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  // The clicked item lights up at once, before the (server-rendered) page arrives.
  const { pendingHref } = useNavPending();
  const pendingPath = pendingHref?.split("?")[0] ?? null;
  // How specifically an item matches a path (the length of the matching link or `also` path), or -1.
  const under = (path: string, href: string) => path === href || path.startsWith(`${href}/`);
  const score = (it: NavItem, path: string) =>
    it.external || it.locked ? -1 : it.exact ? (path === it.href ? it.href.length : -1) : Math.max(-1, ...[it.href, ...(it.also ?? [])].map((h) => (under(path, h) ? h.length : -1)));
  // While a page is loading, the item being opened is lit (if the link is one of the menu's).
  const at = pendingPath && sections.some((sec) => sec.items.some((it) => score(it, pendingPath) >= 0)) ? pendingPath : pathname;
  // Only the most specific match is lit: on /admin/support, "Support inbox" and not also "Super admin" (/admin).
  const activeHref = sections
    .flatMap((sec) => sec.items)
    .map((it) => ({ href: it.href, s: score(it, at) }))
    .filter((x) => x.s >= 0)
    .reduce<{ href: string; s: number } | null>((best, x) => (best === null || x.s > best.s ? x : best), null)?.href ?? null;
  return (
    <nav className="flex flex-col gap-4 px-3">
      {sections.map((section, i) => (
        <div key={i}>
          {section.label ? (
            <div className="mb-1 px-2 text-[11px] font-semibold tracking-wider text-subtle uppercase">{section.label}</div>
          ) : null}
          <ul className="flex flex-col gap-0.5">
            {section.items.map((item) => {
              const Icon = NAV_ICONS[item.icon];
              const active = !item.external && !item.locked && item.href === activeHref;
              const itemClass = cn(
                "flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm font-medium transition-colors",
                active ? "bg-brand-soft text-brand" : "text-muted hover:bg-surface-muted hover:text-ink",
              );
              if (item.external) {
                return (
                  <li key={item.href}>
                    <a href={item.href} target="_blank" rel="noopener noreferrer" onClick={onNavigate} className={itemClass}>
                      <Icon className="size-4 shrink-0" />
                      <span className="min-w-0 truncate">{item.label}</span>
                      <ExternalLink className="ml-auto size-3 shrink-0 opacity-60" aria-label="(opens in a new tab)" />
                    </a>
                  </li>
                );
              }
              return (
                <li key={item.locked ? `${item.label}:locked` : item.href}>
                  <IntentLink
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    data-nav-item=""
                    data-nav-icon={item.icon}
                    data-highlight={item.highlight ? "" : undefined}
                    className={cn(itemClass, item.highlight && !active && "bg-brand-soft/60 text-ink ring-1 ring-brand/40")}
                  >
                    <Icon className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {/* A small dot keeps the item noticed (e.g. Team Chat while the client is onboarding). */}
                    {item.highlight && !item.badge ? <span aria-hidden className="size-2 shrink-0 rounded-full bg-brand" /> : null}
                    {item.locked ? <Lock className="size-3.5 shrink-0 opacity-60" aria-label="(locked until onboarding is complete)" /> : null}
                    {item.badge ? <span className="shrink-0 rounded-full bg-brand px-1.5 text-[11px] font-semibold leading-5 text-on-brand" aria-label={`${item.badge} unread`}>{item.badge > 99 ? "99+" : item.badge}</span> : null}
                    <ItemPending />
                  </IntentLink>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/** A small spinner in the menu item while its page loads. */
function ItemPending() {
  const { pending } = useLinkStatus();
  return pending ? <Loader2 className="size-3.5 shrink-0 animate-spin text-brand" aria-hidden /> : null;
}

/** Desktop sidebar plus a slide-out version for phones. `top` and `bottom` are server-rendered slots. */
export function Sidebar({ sections, top, bottom }: { sections: NavSection[]; top: ReactNode; bottom: ReactNode }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const deskNav = useRef<HTMLDivElement>(null);
  const phoneNav = useRef<HTMLDivElement>(null);
  // The menu's and page tabs' route trees, so hovering an item can fetch its page ahead (components/route-warm.ts).
  const warm = useRouteWarmup(pathname);
  useEffect(() => {
    if (open) warm();
  }, [open, warm]);
  // Keep the open page's menu item in view in a long menu (on first load, after each move, and when the phone menu opens).
  useEffect(() => {
    const centre = (box: HTMLDivElement | null) => {
      const item = box?.querySelector<HTMLElement>('[aria-current="page"]');
      if (!box || !item) return;
      const b = box.getBoundingClientRect();
      const r = item.getBoundingClientRect();
      if (r.top < b.top || r.bottom > b.bottom) box.scrollTop += r.top - b.top - b.height / 2 + r.height / 2;
    };
    centre(deskNav.current);
    if (!open) return;
    const frame = requestAnimationFrame(() => centre(phoneNav.current));
    return () => cancelAnimationFrame(frame);
  }, [pathname, open]);
  // Opening the help chat from the phone menu closes the menu, so the chat isn't hidden behind it.
  useEffect(() => {
    const close = () => setOpen(false);
    window.addEventListener(HELP_CHAT_EVENT, close);
    return () => window.removeEventListener(HELP_CHAT_EVENT, close);
  }, []);
  // On a phone the menu's close button sits top right, so the switcher there stops short of it.
  const content = (onNavigate?: () => void, navRef?: Ref<HTMLDivElement>, phone = false) => (
    <div className="flex h-full flex-col">
      <div className={cn("px-3 pt-3 pb-4", phone && "pr-12")}>{top}</div>
      <div ref={navRef} className="flex-1 overflow-y-auto overscroll-contain pb-4 [scrollbar-width:thin]">
        <NavList sections={sections} onNavigate={onNavigate} />
      </div>
      <div className="border-t border-line p-3">{bottom}</div>
    </div>
  );

  return (
    <>
      <aside data-safe-area="side" onPointerEnter={warm} className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-line bg-surface lg:block print:hidden!">{content(undefined, deskNav)}</aside>

      <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
        <div data-safe-area="topbar" className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-line bg-surface/90 px-4 backdrop-blur lg:hidden print:hidden">
          <DialogPrimitive.Trigger className="-ml-1 rounded-lg p-1.5 text-muted hover:bg-surface-muted" aria-label="Open menu">
            <Menu className="size-5" />
          </DialogPrimitive.Trigger>
          <div className="min-w-0 flex-1">{top}</div>
        </div>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/40 animate-in lg:hidden" />
          <DialogPrimitive.Content data-safe-area="side" className="fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] border-r border-line bg-surface shadow-lg lg:hidden">
            <DialogPrimitive.Title className="sr-only">Menu</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">Navigation</DialogPrimitive.Description>
            <DialogPrimitive.Close className="absolute top-3 right-3 rounded-md p-1 text-muted hover:bg-surface-muted" aria-label="Close menu">
              <X className="size-4" />
            </DialogPrimitive.Close>
            {content(() => setOpen(false), phoneNav, true)}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}
