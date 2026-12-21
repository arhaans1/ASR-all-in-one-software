"use client";

import { MessageCircle, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { IntentLink } from "../intent-link";

/**
 * While a client of a "Managed by Agency" account is onboarding (docs/ONBOARDING-REVAMP.md "Onboarding lock"), a
 * coachmark points at Team Chat: a ring around the menu item (on a phone, around the menu button) and a small callout
 * with "Got it". Only the callout takes clicks; the ring lets them through, so the onboarding form and Team Chat stay
 * usable. "Got it" (or opening Team Chat) is remembered for this account in this browser; the item keeps its subtle
 * highlight from the menu (NavItem.highlight) until onboarding is complete. The layout renders this only while the
 * account is locked for the client, so it's gone once onboarding is done.
 */
export function teamChatCoachmarkKey(subAccountId: string): string {
  return `asr:team-chat-coachmark:${subAccountId}`;
}

function readDismissed(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function saveDismissed(key: string): void {
  try {
    window.localStorage.setItem(key, "1");
  } catch {
    // Storage blocked (private window): it simply shows again next time.
  }
}

type Box = { top: number; left: number; width: number; height: number };

/** Where an element is on screen, or null when it isn't shown (display: none, e.g. the desktop menu on a phone). */
function boxOf(el: Element | null): Box | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return null;
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}

export function TeamChatCoachmark({ subAccountId, teamChatHref }: { subAccountId: string; teamChatHref: string }) {
  const key = teamChatCoachmarkKey(subAccountId);
  const pathname = usePathname();
  const onTeamChat = pathname === teamChatHref || pathname.startsWith(`${teamChatHref}/`);
  // Unknown until mounted (storage is browser-only), so the server render and the first client render agree.
  const [dismissed, setDismissed] = useState<boolean | null>(null);
  const [desk, setDesk] = useState<Box | null>(null);
  const [phone, setPhone] = useState<Box | null>(null);
  // The sidebar shows from Tailwind's lg (1024 px); below it the menu is behind the top bar's button.
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => setWide(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  useEffect(() => setDismissed(readDismissed(key)), [key]);
  // Opening Team Chat is what the tip asks for: it counts as seen.
  useEffect(() => {
    if (onTeamChat && dismissed === false) {
      saveDismissed(key);
      setDismissed(true);
    }
  }, [onTeamChat, dismissed, key]);

  const show = dismissed === false && !onTeamChat;
  const measure = useCallback(() => {
    setDesk(boxOf(document.querySelector('aside [data-nav-icon="team_chat"]')));
    setPhone(boxOf(document.querySelector('[data-safe-area="topbar"] [aria-label="Open menu"]')));
  }, []);
  useEffect(() => {
    if (!show) return;
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    later();
    window.addEventListener("resize", later);
    // The menu scrolls on its own (capture catches every scroll box), and the page may scroll under the sticky top bar.
    window.addEventListener("scroll", later, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", later);
      window.removeEventListener("scroll", later, true);
    };
  }, [show, measure, pathname, wide]);

  if (!show) return null;
  const dismiss = () => {
    saveDismissed(key);
    setDismissed(true);
  };
  const bubble = (side: "left" | "top") => (
    <div
      role="note"
      aria-label="Tip: Team Chat"
      data-testid="team-chat-coachmark"
      data-side={side}
      className="pointer-events-auto relative w-72 max-w-[calc(100vw-2rem)] rounded-xl bg-brand p-3.5 pr-9 text-sm text-on-brand shadow-lg"
    >
      {/* The arrow, pointing at the item (desktop) or at the menu button (phone). */}
      <span
        aria-hidden
        className={side === "left" ? "absolute top-1/2 -left-1.5 size-3 -translate-y-1/2 rotate-45 bg-brand" : "absolute -top-1.5 left-4 size-3 rotate-45 bg-brand"}
      />
      <button type="button" onClick={dismiss} aria-label="Dismiss tip" className="absolute top-2 right-2 rounded-md p-1 opacity-80 hover:bg-white/15 hover:opacity-100">
        <X className="size-3.5" />
      </button>
      <p className="flex gap-2 leading-snug">
        <MessageCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>
          Need help with the onboarding worksheet? Click <strong>Team Chat</strong> anytime to message our team.
        </span>
      </p>
      <div className="mt-3 flex items-center justify-end gap-2">
        {side === "top" ? (
          <IntentLink href={teamChatHref} onClick={dismiss} className="rounded-lg px-2.5 py-1 text-xs font-semibold underline-offset-2 hover:underline">
            Open Team Chat
          </IntentLink>
        ) : null}
        <button type="button" onClick={dismiss} className="rounded-lg bg-on-brand px-3 py-1 text-xs font-semibold text-brand hover:opacity-90">
          Got it
        </button>
      </div>
    </div>
  );

  const ring = (b: Box) => (
    <span
      aria-hidden
      data-testid="team-chat-coachmark-ring"
      className="fixed rounded-lg ring-2 ring-brand ring-offset-2 ring-offset-surface motion-safe:animate-pulse"
      style={{ top: b.top, left: b.left, width: b.width, height: b.height }}
    />
  );

  // pointer-events-none on the frame: only the callout itself takes clicks; the page and the menu work as normal.
  return (
    <div className="pointer-events-none fixed inset-0 z-[35] print:hidden">
      {wide ? (
        // Desktop: next to the Team Chat item in the sidebar.
        desk ? (
          <>
            {ring(desk)}
            <div className="fixed" style={{ top: Math.max(8, desk.top + desk.height / 2), left: desk.left + desk.width + 14 }}>
              <div className="-translate-y-1/2">{bubble("left")}</div>
            </div>
          </>
        ) : null
      ) : (
        // Phones and tablets: the menu is behind the menu button in the top bar, so point there.
        <>
          {phone ? ring(phone) : null}
          <div className="fixed" style={{ top: (phone ? phone.top + phone.height : 56) + 12, left: Math.max(16, (phone?.left ?? 16) - 6) }}>
            {bubble("top")}
          </div>
        </>
      )}
    </div>
  );
}
