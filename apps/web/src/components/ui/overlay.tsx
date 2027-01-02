"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { takeBack } from "@/lib/back-event";
import { cn } from "./cn";

/** The X of a dialog or panel. Back (the browser's, or Android's in the phone app) does the same as pressing it, instead of leaving the page. */
function CloseX() {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => takeBack(() => ref.current?.click()), []);
  return (
    <DialogPrimitive.Close ref={ref} className="rounded-md p-1 text-muted hover:bg-surface-muted hover:text-ink" aria-label="Close">
      <X className="size-4" />
    </DialogPrimitive.Close>
  );
}

/** Centered modal dialog. Pass a trigger element, or control with open/onOpenChange. */
export function Dialog({
  trigger,
  title,
  description,
  children,
  open,
  onOpenChange,
  wide,
  extraWide,
  over,
}: {
  trigger?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  wide?: boolean;
  /** Full-width editors (e.g. the email designer). */
  extraWide?: boolean;
  /** Opened from another dialog: dims that one too. */
  over?: boolean;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {trigger ? <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger> : null}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={cn("fixed inset-0 bg-black/40 backdrop-blur-[2px] animate-in", over ? "z-[60]" : "z-40")} />
        <DialogPrimitive.Content
          className={cn(
            // On a phone it's a sheet from the bottom edge (easier to reach, room for the keyboard); a centred card from sm up.
            "fixed overflow-y-auto border border-line bg-surface p-5 shadow-lg animate-in sm:p-6",
            "inset-x-0 bottom-0 max-h-[92dvh] rounded-t-2xl pb-[max(1.25rem,env(safe-area-inset-bottom))]",
            "sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:max-h-[90vh] sm:w-[calc(100vw-2rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:pb-6",
            over ? "z-[60]" : "z-50",
            extraWide ? "sm:max-w-6xl" : wide ? "sm:max-w-2xl" : "sm:max-w-md",
          )}
        >
          <div className="mb-5 flex items-start justify-between gap-4">
            <div>
              <DialogPrimitive.Title className="text-base font-semibold text-ink">{title}</DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="mt-1 text-sm text-muted">{description}</DialogPrimitive.Description>
              ) : (
                <DialogPrimitive.Description className="sr-only">{title}</DialogPrimitive.Description>
              )}
            </div>
            <CloseX />
          </div>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** Panel that slides in from the right (for details and editing). */
export function Sheet({
  title,
  description,
  children,
  open,
  onOpenChange,
  trigger,
  wide,
  footer,
  ...data
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactNode;
  wide?: boolean;
  /** Pinned under the scrolling content (opaque), e.g. Apply / Reset. */
  footer?: ReactNode;
  /** data-* attributes for the panel. */
  [data: `data-${string}`]: string | undefined;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {trigger ? <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger> : null}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/30 animate-in" />
        <DialogPrimitive.Content {...data} className={cn("fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-line bg-surface shadow-lg animate-slide-in", wide ? "max-w-2xl" : "max-w-md")}>
          <div className="flex items-start justify-between gap-4 border-b border-line px-6 py-4">
            <div className="min-w-0">
              <DialogPrimitive.Title className="truncate text-base font-semibold text-ink">{title}</DialogPrimitive.Title>
              <DialogPrimitive.Description className={description ? "mt-0.5 text-sm text-muted" : "sr-only"}>
                {description ?? title}
              </DialogPrimitive.Description>
            </div>
            <CloseX />
          </div>
          <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
          {footer ? (
            <div className="shrink-0 border-t border-line bg-surface px-6 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]" data-sheet-footer="">
              {footer}
            </div>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export const DialogClose = DialogPrimitive.Close;

export function DropdownMenu({
  trigger,
  children,
  align = "end",
  className,
  open,
  onOpenChange,
}: {
  trigger: ReactNode;
  children: ReactNode;
  align?: "start" | "end";
  className?: string;
  /** Pass both to open and close it from outside. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <Menu.Root open={open} onOpenChange={onOpenChange}>
      <Menu.Trigger asChild>{trigger}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align={align}
          sideOffset={6}
          collisionPadding={8}
          // A long menu (e.g. a form's "Add field") scrolls instead of running off the screen.
          className={cn("z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-48 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-lg animate-in", className)}
        >
          {children}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

export function DropdownLabel({ children }: { children: ReactNode }) {
  return <Menu.Label className="px-2 py-1.5 text-xs font-medium text-muted">{children}</Menu.Label>;
}

export function DropdownSeparator() {
  return <Menu.Separator className="my-1 h-px bg-line" />;
}

export function DropdownItem({
  children,
  onSelect,
  danger,
  asChild,
  disabled,
  keepOpen,
  className,
}: {
  children: ReactNode;
  onSelect?: () => void;
  danger?: boolean;
  asChild?: boolean;
  disabled?: boolean;
  /** Choosing it leaves the menu open (it changes what the menu shows). */
  keepOpen?: boolean;
  className?: string;
}) {
  return (
    <Menu.Item
      asChild={asChild}
      onSelect={(e) => {
        if (keepOpen) e.preventDefault();
        onSelect?.();
      }}
      disabled={disabled}
      className={cn(
        "flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm outline-none select-none data-[disabled]:cursor-default data-[disabled]:opacity-50 data-[highlighted]:bg-surface-muted [&_svg]:size-4 [&_svg]:text-muted",
        danger ? "text-danger" : "text-ink",
        className,
      )}
    >
      {children}
    </Menu.Item>
  );
}

/** Where a right-click menu opens: the pointer, in the viewport's coordinates. */
export type MenuPoint = { x: number; y: number };

/** Text fields keep the browser's own menu (copy, paste, spelling). */
export function keepsBrowserMenu(target: EventTarget | null) {
  return target instanceof Element && !!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
}

/**
 * A right-click menu: `onContextMenu` on the element opens `<ContextMenu at={at} onClose={close}>` at the pointer, in
 * place of the browser's menu. The Menu key or Shift+F10 on a focused element opens it at that element. Focus goes back
 * to where it was when the menu closes.
 */
export function useContextMenu() {
  const [at, setAt] = useState<MenuPoint | null>(null);
  const back = useRef<HTMLElement | null>(null);
  const onContextMenu = useCallback((e: ReactMouseEvent<HTMLElement>) => {
    if (keepsBrowserMenu(e.target)) return;
    // Events from portals (an open menu, a dialog) reach their React parent too: only a right-click on the element
    // itself opens the menu. Inside an open menu there's no menu at all.
    if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) {
      e.stopPropagation();
      if (e.target instanceof Element && e.target.closest('[role="menu"]')) e.preventDefault();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const active = document.activeElement;
    back.current = active instanceof HTMLElement && active !== document.body ? active : null;
    // From the keyboard there's no pointer: open at the focused element (or the one right-clicked).
    if (!e.clientX && !e.clientY) {
      const el = e.target instanceof Element ? e.target : e.currentTarget;
      const r = el.getBoundingClientRect();
      setAt({ x: r.left, y: r.bottom });
    } else setAt({ x: e.clientX, y: e.clientY });
  }, []);
  const close = useCallback(() => {
    setAt(null);
    const el = back.current;
    back.current = null;
    if (el?.isConnected) el.focus({ preventScroll: true });
  }, []);
  return { at, onContextMenu, close };
}

/**
 * The menu itself: the same items as a DropdownMenu (DropdownItem, DropdownSeparator), opened at a point. It stays in the
 * viewport (it flips and shifts at the edges), arrow keys and Enter work, and Escape or a click outside closes it.
 */
export function ContextMenu({ at, onClose, label, children, className }: { at: MenuPoint | null; onClose: () => void; label?: string; children: ReactNode; className?: string }) {
  // The right-click that opened the menu ends with a button release, often over the menu (at the window's edge the menu
  // moves under the pointer). That release isn't a choice: only a press that starts inside the menu picks an item.
  const pressedIn = useRef<MenuPoint | null>(null);
  if (!at) return null;
  return createPortal(
    <Menu.Root open modal={false} onOpenChange={(o) => !o && onClose()}>
      <Menu.Trigger asChild>
        <span aria-hidden tabIndex={-1} style={{ position: "fixed", left: at.x, top: at.y, width: 0, height: 0 }} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align="start"
          side="bottom"
          sideOffset={2}
          collisionPadding={8}
          aria-label={label}
          data-testid="context-menu"
          onCloseAutoFocus={(e) => e.preventDefault()}
          onPointerDownCapture={() => (pressedIn.current = at)}
          onPointerUpCapture={(e) => {
            if (pressedIn.current === at) return;
            e.preventDefault();
            e.stopPropagation();
          }}
          className={cn("z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-48 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-lg animate-in", className)}
        >
          {children}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>,
    document.body,
  );
}
