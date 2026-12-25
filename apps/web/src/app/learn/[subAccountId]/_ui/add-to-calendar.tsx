"use client";

import * as Menu from "@radix-ui/react-dropdown-menu";
import { CalendarPlus, ChevronDown } from "lucide-react";
import { usePortalRoot } from "./portal-root";

/**
 * One "Add to calendar" button for a portal event (docs/COMMUNITY.md "Add to calendar"): a small menu with Google
 * Calendar, Apple Calendar (the event file, which opens the Add Event sheet on iPhone, iPad and Mac), Outlook (Outlook on
 * the web) and, for the Outlook app or any other calendar, the same file as a download. No file-format wording.
 */
export function AddToCalendar({ google, outlook, file, color }: { google: string; outlook: string; /** The event's calendar file (served inline). */ file: string; color: string }) {
  const [root, rootRef] = usePortalRoot();
  const item = "flex min-h-11 w-full items-center rounded-lg px-3 text-[15px] text-[var(--text-soft)] outline-none select-none data-[highlighted]:bg-black/5 data-[highlighted]:text-black";
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger asChild>
        <button ref={rootRef} type="button" data-add-to-calendar className="inline-flex h-11 items-center justify-center gap-1.5 rounded-xl px-3.5 font-medium ring-1 ring-black/10 hover:bg-black/[0.03] data-[state=open]:bg-black/[0.05]">
          <CalendarPlus className="size-4" style={{ color: "var(--primary-ink)" }} aria-hidden="true" /> Add to calendar
          <ChevronDown className="size-3.5 text-[var(--muted)]" aria-hidden="true" />
        </button>
      </Menu.Trigger>
      <Menu.Portal container={root}>
        <Menu.Content
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 min-w-[14rem] max-w-[calc(100vw-16px)] rounded-xl bg-white p-1 shadow-lg ring-1 ring-black/10"
        >
          <Menu.Item asChild>
            <a href={google} target="_blank" rel="noopener noreferrer" className={item}>Google Calendar</a>
          </Menu.Item>
          <Menu.Item asChild>
            <a href={file} className={item}>Apple Calendar</a>
          </Menu.Item>
          <Menu.Item asChild>
            <a href={outlook} target="_blank" rel="noopener noreferrer" className={item}>Outlook</a>
          </Menu.Item>
          <Menu.Separator className="my-1 h-px bg-black/5" />
          <Menu.Item asChild>
            <a href={`${file}?download=1`} className={`${item} text-[var(--muted)]`}>Outlook app or another calendar</a>
          </Menu.Item>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
