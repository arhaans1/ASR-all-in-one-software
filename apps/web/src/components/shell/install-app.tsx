"use client";

import { Check, Download, ExternalLink, Smartphone } from "lucide-react";
import { ANDROID_PLAY_STORE_URL, IOS_APP_STORE_URL } from "@/lib/app-stores";
import { nativePlatformOf } from "@/lib/native-app-ua";
import { registerServiceWorker } from "../install-prompt";
import { Badge } from "../ui";
import { Dialog, DropdownItem } from "../ui/overlay";

/**
 * "Install app" for the team app (docs/ARCHITECTURE.md "Install app"): a chooser with the ASR CRM phone app's store
 * pages, iOS and Android (lib/app-stores.ts). Inside the phone app itself there's nothing to install, and Apple doesn't
 * let an iPhone app point at another store, so it only says "App installed" there.
 * The service worker (public/sw.js) is registered here too: it only adds an offline screen and caches build files.
 */

// The team app's service worker (public/sw.js), for the whole app; the member portal registers its own (portal-sw.js).
registerServiceWorker("/sw.js", "/");
if (typeof window !== "undefined") {
  // The app icon's badge counts waiting push notifications (public/sw.js); opening the app clears it.
  const nav = navigator as Navigator & { clearAppBadge?: () => Promise<void> };
  if (nav.clearAppBadge) {
    const clear = () => document.visibilityState === "visible" && nav.clearAppBadge!().catch(() => {});
    clear();
    document.addEventListener("visibilitychange", clear);
  }
}

/** The menu item (the menu's items only render in the browser, once it's open). `onOpen` opens the chooser, which is outside the menu. */
export function InstallAppMenuItem({ onOpen }: { onOpen: () => void }) {
  if (nativePlatformOf(navigator.userAgent)) {
    return (
      <div className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted [&_svg]:size-4" data-testid="app-installed">
        <Check className="text-success" /> App installed
      </div>
    );
  }
  return (
    // Opens once the menu has closed, so the menu's focus and pointer locks never outlive it.
    <DropdownItem onSelect={() => setTimeout(onOpen, 0)}>
      <Download /> Install app
    </DropdownItem>
  );
}

const option = "flex w-full items-center gap-3 rounded-xl border border-line p-4 text-left";

/** The platform chooser: iOS opens the App Store; Android opens Google Play, or says "Coming soon" until it's there. */
export function InstallAppDialog({ open, onOpenChange, androidUrl = ANDROID_PLAY_STORE_URL }: { open: boolean; onOpenChange: (open: boolean) => void; androidUrl?: string | null }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Install the app" description="Get ASR CRM on your phone. Which one do you use?">
      <div className="grid gap-3 sm:grid-cols-2">
        <StoreLink href={IOS_APP_STORE_URL} name="iOS" store="App Store" />
        {androidUrl ? (
          <StoreLink href={androidUrl} name="Android" store="Google Play" />
        ) : (
          <button type="button" disabled className={`${option} cursor-not-allowed bg-surface-muted/50 text-muted`}>
            <Smartphone className="size-6 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-semibold">Android</span>
              <span className="block text-xs">Google Play</span>
            </span>
            <Badge>Coming soon</Badge>
          </button>
        )}
      </div>
    </Dialog>
  );
}

function StoreLink({ href, name, store }: { href: string; name: string; store: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`${option} bg-surface hover:border-line-strong hover:bg-surface-muted`}>
      <Smartphone className="size-6 shrink-0 text-brand" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-ink">{name}</span>
        <span className="block text-xs text-muted">{store}</span>
      </span>
      <ExternalLink className="size-4 shrink-0 text-subtle" aria-hidden />
    </a>
  );
}
