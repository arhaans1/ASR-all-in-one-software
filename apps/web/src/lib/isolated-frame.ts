import { inlineVideos } from "@asr/core/inline-videos";
import { browserPagesOrigin } from "./pages-origin";
import { PAGES_IFRAME_ALLOW } from "./site-html";

/** Not while another website frames this page: the pages host only lets the app (and clients' domains) frame it. */
function topReachable(): boolean {
  try {
    return Boolean(window.top?.location.href);
  } catch {
    return false;
  }
}

/** Relative addresses stay this page's, as they are in srcdoc (a custom code section's own `<base target>`). */
const withBase = (html: string) => html.replace('<base target="_top">', () => `<base href="${location.href.split("#")[0]!.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}" target="_top">`);

const FLAGS = ["allow-same-origin", "allow-presentation"];
/** What stops a frame's current wait, for the next HTML in the same frame. */
const waiting = new WeakMap<HTMLIFrameElement, () => void>();

/**
 * Runs HTML in a frame on the isolated pages host (/api/page-frame, docs/FUNNELS.md "The pages host"), where players in it
 * have a real origin. When that host can't be used or doesn't answer in 6 seconds, the HTML shows in srcdoc, as before.
 * Loaded only for HTML with a player (components/embed-frame.tsx).
 */
export function isolateFrame(frame: HTMLIFrameElement, html: string): void {
  waiting.get(frame)?.();
  const origin = topReachable() ? browserPagesOrigin() : null;
  // `allow-same-origin` goes with the pages host's address only: on srcdoc it would be this page's own origin. (Flags
  // apply from the frame's next navigation, so they're set or taken away before it.)
  const plain = () => {
    stop();
    for (const flag of FLAGS) frame.sandbox.remove(flag);
    frame.srcdoc = html;
  };
  // Answers every load of the frame, not only the first: new HTML may arrive while the last one is still loading.
  const onMessage = (e: MessageEvent) => {
    if (!frame.isConnected) return stop();
    if (e.origin !== origin || e.source !== frame.contentWindow || (e.data as { type?: unknown } | null)?.type !== "asr:frame:ready") return;
    clearTimeout(timer);
    frame.contentWindow?.postMessage({ type: "asr:frame:doc", html: withBase(inlineVideos(html)) }, origin);
  };
  const timer = setTimeout(plain, 6000);
  const stop = () => {
    clearTimeout(timer);
    window.removeEventListener("message", onMessage);
  };
  if (!origin) return plain();
  waiting.set(frame, stop);
  window.addEventListener("message", onMessage);
  for (const flag of FLAGS) frame.sandbox.add(flag);
  frame.allow = PAGES_IFRAME_ALLOW;
  frame.allowFullscreen = true;
  frame.referrerPolicy = "origin";
  frame.removeAttribute("srcdoc");
  frame.src = `${origin}/api/page-frame`;
}
