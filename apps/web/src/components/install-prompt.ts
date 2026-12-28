"use client";

import { useSyncExternalStore } from "react";
import { nativePlatformOf } from "@/lib/native-app-ua";

/**
 * The browser's install state and service worker registration, for the team app (its service worker only) and the member
 * portal's (app/learn/[subAccountId]/_ui/install-app.tsx). Each page installs the app its own manifest describes; this
 * only keeps the browser's prompt and says whether it's already installed.
 *  - Chrome, Edge and Android: the browser's own install prompt (`beforeinstallprompt`, kept from page load);
 *  - iPhone / iPad (Safari has no prompt): `ios`, for the Share → Add to Home Screen steps;
 *  - running as the installed app (standalone) or just installed: nothing to do.
 */

type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
export type InstallState = { prompt: InstallPrompt | null; installed: boolean; standalone: boolean; ios: boolean };

const SERVER: InstallState = { prompt: null, installed: false, standalone: false, ios: false };
let state: InstallState = SERVER;
const listeners = new Set<() => void>();
const set = (next: Partial<InstallState>) => {
  state = { ...state, ...next };
  for (const l of listeners) l();
};

function isStandalone() {
  // The ASR CRM phone app is an installed app already.
  return nativePlatformOf(navigator.userAgent) !== null || window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
function isIos() {
  const ua = navigator.userAgent;
  // iPadOS 13+ reports itself as a Mac; touch points tell them apart.
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

// Set up once, as early as the module loads: the browser fires beforeinstallprompt soon after the page loads.
if (typeof window !== "undefined") {
  state = { prompt: null, installed: false, standalone: isStandalone(), ios: isIos() };
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // keep it for our own button instead of the browser's mini bar
    set({ prompt: e as InstallPrompt });
  });
  window.addEventListener("appinstalled", () => set({ prompt: null, installed: true }));
  window.matchMedia("(display-mode: standalone)").addEventListener?.("change", () => set({ standalone: isStandalone() }));
}

export function useInstallApp() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => SERVER,
  );
}

/**
 * Shows the browser's own install prompt when it offered one (true), else false (also when the browser refuses to show
 * it): the caller shows the steps instead. A prompt can be shown once.
 */
export async function promptInstall(s: InstallState): Promise<boolean> {
  if (!s.prompt) return false;
  const p = s.prompt;
  set({ prompt: null });
  try {
    await p.prompt();
  } catch {
    // The browser refused to show it (used up, or not allowed right now): the caller shows the steps instead.
    return false;
  }
  const choice = await p.userChoice.catch(() => null);
  if (choice?.outcome === "accepted") set({ installed: true });
  return true;
}

/**
 * Registers a service worker once the page has loaded (only on https or localhost; failures are ignored). Not in the ASR
 * CRM phone app, where one registered before is taken out: page loads that go through it can reach the server without the
 * app's user agent, and the app has its own push and offline screen.
 */
export function registerServiceWorker(script: string, scope: string) {
  if (typeof window === "undefined" || !("serviceWorker" in navigator) || !window.isSecureContext) return;
  if (nativePlatformOf(navigator.userAgent)) {
    navigator.serviceWorker.getRegistrations().then((all) => all.forEach((r) => void r.unregister().catch(() => {}))).catch(() => {});
    return;
  }
  const register = () => navigator.serviceWorker.register(script, { scope }).catch(() => {});
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
