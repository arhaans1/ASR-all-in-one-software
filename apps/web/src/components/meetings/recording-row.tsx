"use client";

import { ChevronDown } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/components/ui";

/**
 * One recording in a list: a line with its name, facts and status that opens the rest under it when pressed. Closed at first,
 * each on its own. What's inside is made the first time it's opened and then kept, so the player stays where it was; closing
 * pauses it, as there'd be nothing to stop it with.
 */
export function RecordingRow({ title, meta, badge, menu, notice, className, children }: {
  title: string;
  meta?: ReactNode;
  badge: ReactNode;
  /** Next to the line, not part of it: pressing it doesn't open the row. */
  menu?: ReactNode;
  /** Shown whether it's open or not (a question or an error). */
  notice?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const id = useId();
  const toggle = () => {
    if (open) body.current?.querySelectorAll("audio").forEach((a) => a.pause());
    setOpen(!open);
    setSeen(true);
  };
  return (
    <>
      <div className="flex items-center">
        <h3 className="min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={seen ? id : undefined}
            onClick={toggle}
            data-recording-toggle
            className={cn("flex w-full items-center gap-2 rounded-xl text-left hover:bg-surface-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand", className, menu && "pr-1 sm:pr-1")}
          >
            <ChevronDown className={cn("size-4 shrink-0 text-muted transition-transform", !open && "-rotate-90")} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className={cn("block text-sm font-semibold text-ink", open ? "break-words" : "truncate")}>{title}</span>
              {meta ? <span className="block text-xs font-normal break-words text-muted">{meta}</span> : null}
            </span>
            {badge}
          </button>
        </h3>
        {menu ? <div className="shrink-0 pr-2">{menu}</div> : null}
      </div>
      {notice}
      {seen ? <div id={id} ref={body} hidden={!open}>{children}</div> : null}
    </>
  );
}
