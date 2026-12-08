"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ExternalLink, Loader2, Menu, X } from "lucide-react";
import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useNavPending } from "../nav-feedback";
import { cn } from "../ui/cn";
import { NAV_ICONS, type NavSection } from "./icons";

function NavList({ sections, onNavigate }: { sections: NavSection[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  // The clicked item lights up at once, before the (server-rendered) page arrives.
  const { pendingHref } = useNavPending();
  const pendingPath = pendingHref?.split("?")[0] ?? null;
  const hit = (it: NavSection["items"][number], path: string) => !it.external && (it.exact ? path === it.href : path === it.href || path.startsWith(`${it.href}/`));
  // While a page is loading, the item being opened is lit (if the link is one of the menu's).
  const at = pendingPath && sections.some((sec) => sec.items.some((it) => hit(it, pendingPath))) ? pendingPath : pathname;
  return (
    <nav className="flex flex-col gap-5 px-3">
      {sections.map((section, i) => (
        <div key={i}>
          {section.label ? (
            <div className="mb-1 px-2 text-[11px] font-medium tracking-wide text-subtle uppercase">{section.label}</div>
          ) : null}
          <ul className="flex flex-col gap-0.5">
            {section.items.map((item) => {
              const Icon = NAV_ICONS[item.icon];
              const active = hit(item, at);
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
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    data-nav-item=""
                    className={itemClass}
                  >
                    <Icon className="size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    <ItemPending />
                  </Link>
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
  const content = (onNavigate?: () => void) => (
    <div className="flex h-full flex-col">
      <div className="px-3 pt-3 pb-4">{top}</div>
      <div className="flex-1 overflow-y-auto pb-4">
        <NavList sections={sections} onNavigate={onNavigate} />
      </div>
      <div className="border-t border-line p-3">{bottom}</div>
    </div>
  );

  return (
    <>
      <aside data-safe-area="side" className="fixed inset-y-0 left-0 z-30 hidden w-64 border-r border-line bg-surface lg:block print:hidden!">{content()}</aside>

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
            {content(() => setOpen(false))}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}
