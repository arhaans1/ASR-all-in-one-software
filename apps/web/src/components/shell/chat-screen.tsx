"use client";

import type { ReactNode } from "react";
import { useChatViewport } from "@/lib/chat-viewport";
import { cn } from "../ui/cn";

/**
 * A chat that fills the page area (docs/UI.md "Chat screens"). Below lg the whole app frame is locked to the visible
 * screen (globals.css, [data-chat-screen]): the top bar and any notices keep their size, this takes the rest, the page
 * itself never scrolls and the message box stays at the bottom, above the keyboard. Its children need one part with
 * `min-h-0 flex-1 overflow-y-auto`. `locked={false}` leaves the page as it is.
 */
export function ChatScreen({ children, locked = true, wide = false, className }: { children: ReactNode; locked?: boolean; wide?: boolean; className?: string }) {
  useChatViewport(locked);
  return (
    <div data-chat-screen={locked ? "" : undefined} data-wide={wide ? "" : undefined} className={cn(locked && "max-lg:-mx-4 max-lg:-my-6 max-lg:flex max-lg:flex-col max-lg:bg-surface sm:max-lg:-mx-6", className)}>
      {children}
    </div>
  );
}
