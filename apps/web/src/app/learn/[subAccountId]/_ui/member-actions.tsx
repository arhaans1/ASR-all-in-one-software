"use client";

import { IntentLink as Link } from "@/components/intent-link";
import { MessageCircle, Pencil, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const button =
  "inline-flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-semibold ring-1 transition-colors sm:h-10 focus-visible:outline-2 focus-visible:outline-offset-2";
const light = `${button} bg-black/[0.05] text-black/80 ring-black/15 hover:bg-black/[0.09]`;

/**
 * Chat when member chat is on (docs/COMMUNITY.md "Member chat"). When it's off the button still shows, and says so when
 * tapped: the team turns on "Let members message each other" in the main community's Settings.
 */
export function ChatButton({ href, name, on, filled, color }: { href: string; name: string; on: boolean; filled?: boolean; color?: string }) {
  const [note, setNote] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const style = filled && color ? { backgroundColor: color } : undefined;
  const cls = filled ? `${button} text-white shadow-sm ring-transparent hover:opacity-90` : light;
  if (on) {
    return (
      <Link href={href} aria-label={`Chat with ${name}`} data-chat-button="on" className={cls} style={style}>
        <MessageCircle className="size-4 shrink-0" aria-hidden="true" />
        Chat
      </Link>
    );
  }
  return (
    <span className="relative flex min-w-0 flex-1">
      <button
        type="button"
        aria-label={`Chat with ${name}`}
        aria-describedby={note ? "chat-off-note" : undefined}
        data-chat-button="off"
        className={`${cls} opacity-70`}
        style={style}
        onClick={() => {
          setNote(true);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => setNote(false), 4000);
        }}
      >
        <MessageCircle className="size-4 shrink-0" aria-hidden="true" />
        Chat
      </button>
      {note ? (
        <span
          id="chat-off-note"
          role="status"
          className="absolute bottom-full left-0 z-20 mb-2 w-56 rounded-lg bg-[var(--portal-ink,#0b0b10)] px-3 py-2 text-xs leading-snug font-medium text-[var(--portal-canvas,#fff)] shadow-lg"
        >
          Chat isn&apos;t turned on in this community yet.
        </span>
      ) : null}
    </span>
  );
}

/** A card's buttons on the Members tab: Chat and View profile, or Edit profile on your own card. */
export function MemberActions({ base, id, name, me, chatOn }: { base: string; id: string; name: string; me: boolean; chatOn: boolean }) {
  return (
    <div className="relative z-10 mt-auto flex gap-2 pt-3">
      {me ? (
        <Link href={`${base}/account`} data-edit-profile className={light}>
          <Pencil className="size-4 shrink-0" aria-hidden="true" />
          Edit profile
        </Link>
      ) : (
        <ChatButton href={`${base}/chats/${id}`} name={name} on={chatOn} />
      )}
      <Link href={`${base}/members/${id}`} aria-label={`View ${name}'s profile`} data-view-profile className={light}>
        <UserRound className="size-4 shrink-0" aria-hidden="true" />
        <span className="truncate">View profile</span>
      </Link>
    </div>
  );
}
