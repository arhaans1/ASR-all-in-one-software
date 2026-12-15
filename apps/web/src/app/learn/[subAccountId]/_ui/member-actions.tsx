"use client";

import { IntentLink as Link } from "@/components/intent-link";
import { MessageCircle, Pencil } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

// Buttons never shrink below their label (no "View profil…"). "fill": they share a row (flex-1 from a zero basis, at
// least their own width); "row": one button at its own width, top right of a Members row.
const base =
  "inline-flex h-11 min-w-fit items-center justify-center gap-1.5 whitespace-nowrap rounded-lg text-sm font-semibold ring-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2";
const sizes = { fill: `${base} flex-1 basis-0 px-3 sm:h-10`, row: `${base} shrink-0 px-3.5 sm:h-9` } as const;
const lightOf = (size: keyof typeof sizes) => `${sizes[size]} bg-black/[0.05] text-black/80 ring-black/15 hover:bg-black/[0.09]`;

/**
 * Chat when member chat is on (docs/COMMUNITY.md "Member chat"). When it's off the button still shows, and says so when
 * tapped. People on the team (`settingsHref`) get a link straight to the setting that turns it on ("Let members message
 * each other"), and the note stays while they hover or tab into it; members just see the note.
 */
export function ChatButton({
  href,
  name,
  on,
  filled,
  color,
  settingsHref,
  size = "fill",
}: {
  href: string;
  name: string;
  on: boolean;
  filled?: boolean;
  color?: string;
  settingsHref?: string | null;
  size?: keyof typeof sizes;
}) {
  const [note, setNote] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const id = useId();
  useEffect(() => () => clearTimeout(timer.current), []);
  const hideLater = (ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setNote(false), ms);
  };
  const style = filled && color ? { backgroundColor: color } : undefined;
  const cls = filled ? `${sizes[size]} text-white shadow-sm ring-transparent hover:opacity-90` : lightOf(size);
  if (on) {
    return (
      <Link href={href} aria-label={`Chat with ${name}`} data-chat-button="on" className={cls} style={style}>
        <MessageCircle className="size-4 shrink-0" aria-hidden="true" />
        Chat
      </Link>
    );
  }
  const admin = Boolean(settingsHref);
  return (
    <span className={size === "row" ? "relative inline-flex shrink-0" : "relative flex min-w-fit flex-1 basis-0"}>
      <button
        type="button"
        aria-label={`Chat with ${name}`}
        aria-describedby={note ? id : undefined}
        aria-expanded={admin ? note : undefined}
        data-chat-button="off"
        className={`${cls} opacity-70`}
        style={style}
        onClick={() => {
          setNote(true);
          hideLater(admin ? 8000 : 4000);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setNote(false);
        }}
      >
        <MessageCircle className="size-4 shrink-0" aria-hidden="true" />
        Chat
      </button>
      {note ? (
        <span
          id={id}
          role="status"
          data-chat-off-note={admin ? "admin" : "member"}
          onMouseEnter={() => clearTimeout(timer.current)}
          onMouseLeave={() => hideLater(3000)}
          onFocus={() => clearTimeout(timer.current)}
          onBlur={() => hideLater(3000)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setNote(false);
          }}
          className={`absolute z-20 w-60 ${size === "row" ? "top-full right-0 mt-2" : "bottom-full right-0 mb-2"} rounded-lg bg-[var(--portal-ink,#0b0b10)] px-3 py-2 text-xs leading-snug font-medium text-[var(--portal-canvas,#fff)] shadow-lg`}
        >
          Chat isn&apos;t turned on in this community yet.
          {settingsHref ? (
            <>
              {" "}
              <a href={settingsHref} data-chat-settings className="font-semibold whitespace-nowrap underline underline-offset-2">
                Turn on member chat
              </a>
            </>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

/** A Members row's button, top right like Skool's: Chat, or Edit profile on your own row. The name and photo open the profile. */
export function MemberRowAction({
  base,
  id,
  name,
  me,
  chatOn,
  settingsHref,
}: {
  base: string;
  id: string;
  name: string;
  me: boolean;
  chatOn: boolean;
  settingsHref?: string | null;
}) {
  if (me) {
    return (
      <Link href={`${base}/account`} data-edit-profile className={lightOf("row")}>
        <Pencil className="size-4 shrink-0" aria-hidden="true" />
        Edit profile
      </Link>
    );
  }
  return <ChatButton href={`${base}/chats/${id}`} name={name} on={chatOn} settingsHref={settingsHref} size="row" />;
}
