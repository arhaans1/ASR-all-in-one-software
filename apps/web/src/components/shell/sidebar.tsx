"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ExternalLink, Loader2, Lock, Menu, X } from "lucide-react";
import { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { IntentLink } from "../intent-link";
import { useNavPending } from "../nav-feedback";
import { useRouteWarmup } from "../route-warm";
import { takeBack } from "@/lib/back-event";
import { cn } from "../ui/cn";
import { HELP_CHAT_EVENT } from "../support/help-chat-event";
import { BottomTabs } from "./bottom-tabs";
import type { BottomTab } from "./bottom-tabs-model";
import { NAV_ICONS, type NavSection } from "./icons";
import { activeNavHref } from "./nav-active";

function NavList({ sections, onNavigate }: { sections: NavSection[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  // The clicked item lights up at once, before the (server-rendered) page arrives.
  const { pendingHref } = useNavPending();
  const activeHref = activeNavHref(sections, pathname, pendingHref?.split("?")[0] ?? null);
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

/**
 * Desktop sidebar plus a slide-out version for phones, which the top bar's menu button and the bottom tabs' "More" both
 * open. `top` and `bottom` are server-rendered slots; `tabs` are the phone's bottom tabs, next to "More".
 */
export function Sidebar({ sections, top, bottom, tabs }: { sections: NavSection[]; top: ReactNode; bottom: ReactNode; tabs: BottomTab[] }) {
  const [open, setOpen] = useState(false);
  // "More" opened the menu: closing it gives the focus back to "More", not to the top bar's button.
  const more = useRef<HTMLElement | null>(null);
  const pathname = usePathname();
  const deskNav = useRef<HTMLDivElement>(null);
  const phoneNav = useRef<HTMLDivElement>(null);
  // How high on the screen the pointer is while it's in the desktop menu, else null.
  const pointerY = useRef<number | null>(null);
  // Once a page has landed: the route trees of its tabs and of the menu items near the pointer, so resting on one can
  // fetch its page ahead (components/route-warm.ts).
  useRouteWarmup(pathname, pointerY);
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
  // Back closes the phone menu and stays on the page.
  useEffect(() => (open ? takeBack(() => setOpen(false)) : undefined), [open]);
  // So does any move to another page, and a window that grows to the desktop layout: there the menu is hidden, and left
  // open it would keep the page behind it blocked.
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 64rem)"); // Tailwind's lg
    const close = () => desktop.matches && setOpen(false);
    desktop.addEventListener("change", close);
    return () => desktop.removeEventListener("change", close);
  }, []);
  // On a phone the menu's close button sits top right, so the switcher there stops short of it.
  const content = (onNavigate?: () => void, navRef?: Ref<HTMLDivElement>, phone = false) => (
    <div className="flex h-full flex-col">
      <div className={cn("px-3 pt-3 pb-4", phone && "pr-12")}>{top}</div>
      <div ref={navRef} className="flex-1 overflow-y-auto overscroll-contain pb-4">
        <NavList sections={sections} onNavigate={onNavigate} />
      </div>
      <div className="border-t border-line p-3">{bottom}</div>
    </div>
  );

  return (
    <>
      <aside
        data-safe-area="side"
        onPointerEnter={(e) => {
          pointerY.current = e.clientY;
        }}
        onPointerMove={(e) => {
          pointerY.current = e.clientY;
        }}
        onPointerLeave={() => {
          pointerY.current = null;
        }}
        className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-line bg-surface lg:block print:hidden!"
      >
        {content(undefined, deskNav)}
      </aside>

      <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
        <div data-safe-area="topbar" className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-line bg-surface/90 px-4 backdrop-blur lg:hidden print:hidden">
          <DialogPrimitive.Trigger onClick={() => (more.current = null)} className="-ml-1 rounded-lg p-1.5 text-muted hover:bg-surface-muted" aria-label="Open menu">
            <Menu className="size-5" />
          </DialogPrimitive.Trigger>
          <div className="min-w-0 flex-1">{top}</div>
        </div>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/40 animate-in lg:hidden" />
          <DialogPrimitive.Content
            data-safe-area="side"
            onCloseAutoFocus={(e) => {
              if (!more.current?.isConnected) return;
              e.preventDefault();
              more.current.focus({ preventScroll: true });
            }}
            className="fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] border-r border-line bg-surface shadow-lg lg:hidden"
          >
            <DialogPrimitive.Title className="sr-only">Menu</DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">Navigation</DialogPrimitive.Description>
            <DialogPrimitive.Close className="absolute top-3 right-3 rounded-md p-1 text-muted hover:bg-surface-muted" aria-label="Close menu">
              <X className="size-4" />
            </DialogPrimitive.Close>
            {content(() => setOpen(false), phoneNav, true)}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      <Suspense fallback={null}>
        <BottomTabs
          tabs={tabs}
          sections={sections}
          menuOpen={open}
          onMore={(button) => {
            more.current = button;
            setOpen(true);
          }}
        />
      </Suspense>
    </>
  );
}
