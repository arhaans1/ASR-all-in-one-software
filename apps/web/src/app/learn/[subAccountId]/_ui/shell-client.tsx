"use client";

import { Menu, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { takeBack } from "@/lib/back-event";

/**
 * The portal shell's moving parts (docs/PORTAL-THEME.md "The portal shell"): the phone's left drawer (groups, channels,
 * links: opened from the top bar's menu button or the bottom bar's More) and the desktop sidebar's collapse, which is
 * remembered on the device.
 */
const DrawerContext = createContext<{ open: boolean; setOpen: (v: boolean) => void }>({ open: false, setOpen: () => {} });

export function ShellProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();
  const search = useSearchParams();
  // Going somewhere closes the drawer.
  useEffect(() => setOpen(false), [path, search]);
  return <DrawerContext.Provider value={{ open, setOpen }}>{children}</DrawerContext.Provider>;
}

/** The phone top bar's menu button. */
export function DrawerButton({ className = "", unread = 0 }: { className?: string; unread?: number }) {
  const { open, setOpen } = useContext(DrawerContext);
  return (
    <button type="button" aria-label={unread > 0 ? "Open menu, unread messages" : "Open menu"} aria-expanded={open} aria-controls="portal-drawer" onClick={() => setOpen(true)} className={`relative ${className}`}>
      <Menu className="size-[22px]" aria-hidden="true" />
      {/* Messages live in the drawer on phones: a dot says there's something unread. */}
      {unread > 0 ? <span data-drawer-unread aria-hidden="true" className="absolute top-2 right-2 size-2.5 rounded-full bg-[var(--primary)] ring-2 ring-white" /> : null}
    </button>
  );
}

/** The bottom bar's More tab. */
export function MoreTab({ children, className = "" }: { children: ReactNode; className?: string }) {
  const { open, setOpen } = useContext(DrawerContext);
  return (
    <button type="button" aria-expanded={open} aria-controls="portal-drawer" onClick={() => setOpen(true)} className={className}>
      {children}
    </button>
  );
}

/** The drawer from the left on phones and tablets (below 1024px), holding the sidebar. */
export function Drawer({ children, label }: { children: ReactNode; label: string }) {
  const { open, setOpen } = useContext(DrawerContext);
  const panel = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), [setOpen]);
  // Back closes it and stays on the page.
  useEffect(() => (open ? takeBack(close) : undefined), [open, close]);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLElement>("a, button")?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      if (e.key === "Tab" && panel.current) {
        const items = [...panel.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), summary, input, select, textarea")];
        const first = items[0];
        const last = items.at(-1);
        if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last?.focus());
        else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first?.focus());
      }
    };
    document.addEventListener("keydown", key);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", key);
      document.body.style.overflow = overflow;
      prev?.focus?.();
    };
  }, [open, close]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 lg:hidden" data-portal-drawer>
      <button type="button" aria-label="Close menu" tabIndex={-1} onClick={close} className="absolute inset-0 bg-black/40 motion-safe:animate-[asr-fade-in_200ms_ease-out]" style={{ backgroundColor: "rgba(0,0,0,.4)" }} />
      <div
        ref={panel}
        id="portal-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        data-portal-menu="left"
        className="portal-menu-panel absolute inset-y-0 left-0 flex w-[min(320px,86vw)] flex-col overflow-y-auto pt-[env(safe-area-inset-top)] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[env(safe-area-inset-left)] shadow-2xl motion-safe:animate-[portal-drawer-in_220ms_ease-out]"
      >
        <div className="flex items-center justify-between px-3 pt-2">
          <span className="portal-menu-heading px-2">{label}</span>
          <button type="button" aria-label="Close menu" onClick={close} className="flex size-11 items-center justify-center rounded-full portal-menu-icon">
            <X className="size-5" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

const KEY = "asr_portal_sidebar";

/** The desktop sidebar, collapsible to a slim rail (remembered on this device). */
export function SidebarFrame({ children, collapsedChildren }: { children: ReactNode; collapsedChildren: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem(KEY) === "collapsed");
    } catch {}
  }, []);
  const toggle = () => {
    setCollapsed((c) => {
      try {
        localStorage.setItem(KEY, c ? "open" : "collapsed");
      } catch {}
      return !c;
    });
  };
  return (
    <aside
      data-portal-sidebar
      data-collapsed={collapsed ? "" : undefined}
      aria-label="Community navigation"
      className={`sticky top-[calc(4rem+env(safe-area-inset-top))] hidden h-[calc(100dvh-4rem-env(safe-area-inset-top))] shrink-0 overflow-y-auto pt-6 pr-1.5 pb-6 pl-5 transition-[width] duration-200 lg:block ${collapsed ? "w-[86px]" : "w-[280px]"}`}
    >
      {/* The menu's card: as long as the menu, drawn like the right rail's cards (docs/PORTAL-THEME.md "Menu styling"). */}
      <div data-portal-menu="left" data-portal-menu-card className="portal-menu-card flex flex-col">
        <div className={`flex ${collapsed ? "justify-center" : "justify-end"} px-2 pt-2`}>
          <button
            type="button"
            onClick={toggle}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            className="flex size-9 items-center justify-center rounded-[var(--radius-control,12px)] portal-menu-icon"
          >
            {collapsed ? <PanelLeftOpen className="size-[18px]" aria-hidden="true" /> : <PanelLeftClose className="size-[18px]" aria-hidden="true" />}
          </button>
        </div>
        {collapsed ? collapsedChildren : children}
      </div>
    </aside>
  );
}
