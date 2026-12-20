"use client";

import { Check, Download, Plus, Share, SquarePlus } from "lucide-react";
import { promptInstall, registerServiceWorker, useInstallApp } from "../install-prompt";
import { Button } from "../ui";
import { Dialog } from "../ui/overlay";
import { DropdownItem } from "../ui/overlay";

/**
 * "Install app" for the team app (docs/ARCHITECTURE.md "Install as an app"):
 *  - Chrome, Edge and Android: the browser's own install prompt (`beforeinstallprompt`, kept from page load);
 *  - iPhone / iPad (Safari has no prompt): a dialog with the Share → Add to Home Screen steps;
 *  - other browsers: a dialog pointing at the browser's own menu;
 *  - already running as the installed app (standalone): "App installed", nothing to do.
 * The service worker (public/sw.js) is registered here too: it only adds an offline screen and caches build files.
 * The browser's install state is shared with the member portal's own "Install app" (components/install-prompt.ts).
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

/**
 * The menu item. `onHelp` opens the steps dialog (rendered outside the menu, which unmounts when an item is chosen).
 * Installed or running as the app: a disabled "App installed".
 */
export function InstallAppMenuItem({ onHelp }: { onHelp: () => void }) {
  const s = useInstallApp();
  if (s.standalone || s.installed) {
    return (
      <div className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted [&_svg]:size-4" data-testid="app-installed">
        <Check className="text-success" /> App installed
      </div>
    );
  }
  return (
    <DropdownItem
      onSelect={() => {
        // The prompt (user gesture) goes out now; the steps dialog opens once the menu has closed, so the menu's
        // focus and pointer locks never outlive it.
        void promptInstall(s).then((shown) => {
          if (!shown) setTimeout(onHelp, 0);
        });
      }}
    >
      <Download /> Install app
    </DropdownItem>
  );
}

/** Steps for browsers without an install prompt: Share → Add to Home Screen on iPhone / iPad, the browser menu elsewhere. */
export function InstallAppDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const s = useInstallApp();
  const step = "flex items-start gap-3 rounded-xl border border-line bg-surface-muted/50 p-3 text-sm";
  const num = "flex size-6 shrink-0 items-center justify-center rounded-full bg-brand text-xs font-semibold text-on-brand";
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Install the app" description={s.ios ? "Add ASR to your Home Screen: it opens full screen, like any other app." : "Install ASR on this device: it opens in its own window, like any other app."}>
      {s.ios ? (
        <ol className="space-y-2" data-testid="install-ios-steps">
          <li className={step}>
            <span className={num}>1</span>
            <span>
              Open this page in <b>Safari</b> and tap <b>Share</b> <Share className="inline size-4 align-text-bottom" aria-label="Share icon" /> (bottom of the screen on iPhone, top right on iPad).
            </span>
          </li>
          <li className={step}>
            <span className={num}>2</span>
            <span>
              Scroll down and tap <b>Add to Home Screen</b> <SquarePlus className="inline size-4 align-text-bottom" aria-label="Add icon" />.
            </span>
          </li>
          <li className={step}>
            <span className={num}>3</span>
            <span>
              Tap <b>Add</b>. Open ASR from its icon on your Home Screen and sign in once.
            </span>
          </li>
        </ol>
      ) : (
        <ol className="space-y-2" data-testid="install-browser-steps">
          <li className={step}>
            <span className={num}>1</span>
            <span>
              Use <b>Chrome</b> or <b>Edge</b> (on a phone, computer or Android tablet).
            </span>
          </li>
          <li className={step}>
            <span className={num}>2</span>
            <span>
              Open the browser menu (⋮ or …) and choose <b>Install app</b> or <b>Add to Home screen</b> <Plus className="inline size-4 align-text-bottom" aria-hidden />. On a computer you can also click the install icon at the right of the address bar.
            </span>
          </li>
        </ol>
      )}
      <div className="mt-5 flex justify-end">
        <Button variant="secondary" onClick={() => onOpenChange(false)}>
          Done
        </Button>
      </div>
    </Dialog>
  );
}
