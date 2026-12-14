"use client";

import { Check, Download, Plus, Share, SquarePlus, X } from "lucide-react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useEffect, useState } from "react";
import { promptInstall, registerServiceWorker, useInstallApp } from "@/components/install-prompt";

/**
 * "Install app" in the member portal (docs/COURSES.md "Install the portal as an app"): it installs this business's portal
 * only, from the portal's own manifest (app.webmanifest: its name, app icon and colour, opening on the portal's home),
 * never the team app. Chrome, Edge and Android show the browser's own prompt; iPhone / iPad get the Share → Add to Home
 * Screen steps; other browsers the browser-menu steps. Running as the installed app: "App installed".
 *
 * `base` is the portal's address for this visit ("" on its portal domain, "/learn/<account or name>" otherwise): its
 * service worker (portal-sw.js) is registered with the portal as its scope.
 */

function usePortalWorker(base: string) {
  useEffect(() => registerServiceWorker(`${base}/portal-sw.js`, base || "/"), [base]);
}

function useInstall(base: string) {
  usePortalWorker(base);
  const s = useInstallApp();
  const [help, setHelp] = useState(false);
  const install = async () => {
    if (!(await promptInstall(s))) setHelp(true);
  };
  return { s, installed: s.standalone || s.installed, install, help, setHelp };
}

/** The header's button (every portal page, phones included): hidden once installed or when running as the app. */
export function InstallAppButton({ base, name, color }: { base: string; name: string; color: string }) {
  const { s, installed, install, help, setHelp } = useInstall(base);
  if (installed) return null;
  return (
    <>
      <button
        type="button"
        onClick={install}
        aria-label="Install app"
        title={`Install ${name} as an app`}
        className="flex h-8 items-center gap-1.5 rounded-full px-2 text-sm text-black/60 hover:bg-black/5 hover:text-black sm:px-2.5"
        data-portal-install
      >
        <Download className="size-5 sm:size-4" aria-hidden="true" />
        <span className="hidden sm:inline">Install app</span>
      </button>
      <InstallSteps open={help} onOpenChange={setHelp} ios={s.ios} name={name} color={color} />
    </>
  );
}

/** My account's card: the button, or "App installed". */
export function InstallAppCard({ base, name, color }: { base: string; name: string; color: string }) {
  const { s, installed, install, help, setHelp } = useInstall(base);
  return (
    <section className="mt-8 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5" aria-labelledby="install-app-title">
      <h2 id="install-app-title" className="font-semibold">
        App
      </h2>
      {installed ? (
        <p className="mt-2 flex items-center gap-2 text-sm text-black/70" data-testid="portal-app-installed">
          <Check className="size-4 text-emerald-600" aria-hidden="true" /> App installed
        </p>
      ) : (
        <>
          <p className="mt-1 text-sm text-black/60">Open {name} from your home screen, full screen like any other app.</p>
          <button type="button" onClick={install} className="mt-3 inline-flex items-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold text-white" style={{ backgroundColor: color }}>
            <Download className="size-4" aria-hidden="true" /> Install app
          </button>
        </>
      )}
      <InstallSteps open={help} onOpenChange={setHelp} ios={s.ios} name={name} color={color} />
    </section>
  );
}

/** Steps for browsers without an install prompt, in the business's own name (never the platform's). */
function InstallSteps({ open, onOpenChange, ios, name, color }: { open: boolean; onOpenChange: (open: boolean) => void; ios: boolean; name: string; color: string }) {
  const step = "flex items-start gap-3 rounded-xl bg-black/[0.03] p-3 text-sm ring-1 ring-black/5";
  const num = (n: number) => (
    <span className="flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white" style={{ backgroundColor: color }}>
      {n}
    </span>
  );
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <DialogPrimitive.Content className="fixed inset-x-0 bottom-0 z-50 max-h-[92dvh] overflow-y-auto rounded-t-2xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-[#0b0b10] shadow-lg sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-[calc(100vw-2rem)] sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <DialogPrimitive.Title className="text-lg font-semibold">Install the app</DialogPrimitive.Title>
            <DialogPrimitive.Close aria-label="Close" className="rounded-full p-1 text-black/50 hover:bg-black/5 hover:text-black">
              <X className="size-4" />
            </DialogPrimitive.Close>
          </div>
          <DialogPrimitive.Description className="mt-1 text-sm text-black/60">
            {ios ? `Add ${name} to your Home Screen: it opens full screen, like any other app.` : `Install ${name} on this device: it opens in its own window, like any other app.`}
          </DialogPrimitive.Description>
          {ios ? (
            <ol className="mt-4 space-y-2" data-testid="install-ios-steps">
              <li className={step}>
                {num(1)}
                <span>
                  Open this page in <b>Safari</b> and tap <b>Share</b> <Share className="inline size-4 align-text-bottom" aria-label="Share icon" /> (bottom of the screen on iPhone, top right on iPad).
                </span>
              </li>
              <li className={step}>
                {num(2)}
                <span>
                  Scroll down and tap <b>Add to Home Screen</b> <SquarePlus className="inline size-4 align-text-bottom" aria-label="Add icon" />.
                </span>
              </li>
              <li className={step}>
                {num(3)}
                <span>
                  Tap <b>Add</b>. Open {name} from its icon on your Home Screen and sign in once.
                </span>
              </li>
            </ol>
          ) : (
            <ol className="mt-4 space-y-2" data-testid="install-browser-steps">
              <li className={step}>
                {num(1)}
                <span>
                  Use <b>Chrome</b> or <b>Edge</b> (on a phone, computer or Android tablet).
                </span>
              </li>
              <li className={step}>
                {num(2)}
                <span>
                  Open the browser menu (⋮ or …) and choose <b>Install app</b> or <b>Add to Home screen</b> <Plus className="inline size-4 align-text-bottom" aria-hidden />. On a computer you can also click the install icon at the right of the address bar.
                </span>
              </li>
            </ol>
          )}
          <div className="mt-5 flex justify-end">
            <DialogPrimitive.Close className="rounded-xl px-4 py-2 text-sm font-semibold ring-1 ring-black/10 hover:bg-black/5">Done</DialogPrimitive.Close>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
