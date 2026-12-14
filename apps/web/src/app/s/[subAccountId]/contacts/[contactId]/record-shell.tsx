"use client";

import { Check, ChevronDown, Copy, Mail, MessageCircle, MessagesSquare, MoreHorizontal, Phone, StickyNote } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/overlay";
import { cn } from "@/components/ui/cn";
import { emitRecord, readStore, useRecordEvent, writeStore, type RecordAction, type RecordTab } from "./record-events";

const TABS: { key: RecordTab; label: string }[] = [
  { key: "activity", label: "Activity" },
  { key: "details", label: "Details" },
  { key: "overview", label: "Overview" },
];
const TAB_KEY = "asr:contact-tab";

/**
 * The three parts of the contact page: About (left), Activity (centre) and Linked (right). From 1360px wide they
 * sit side by side; from 1024px About and Linked share the left column; on a phone one shows at a time under the
 * Activity / Details / Overview tabs (`?tab=`, remembered). Each part is in the page once (never copied per size).
 */
export function RecordZones({ about, activity, linked, initialTab }: { about: ReactNode; activity: ReactNode; linked: ReactNode; initialTab: RecordTab | null }) {
  const [tab, setTab] = useState<RecordTab>(initialTab ?? "activity");
  useEffect(() => {
    if (initialTab) return;
    const saved = readStore<RecordTab | null>(TAB_KEY, null);
    if (saved && TABS.some((t) => t.key === saved)) setTab(saved);
  }, [initialTab]);
  const choose = (next: RecordTab) => {
    setTab(next);
    writeStore(TAB_KEY, next);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", next);
    window.history.replaceState(window.history.state, "", url);
  };
  useRecordEvent((a: RecordAction) => {
    if (a.type === "compose") choose("activity");
    if (a.type === "tab") choose(a.tab);
  });
  const id = useId();
  return (
    <>
      <div role="tablist" aria-label="Contact sections" className="sticky top-14 z-20 -mx-4 mb-4 flex border-b border-line bg-canvas/95 px-4 backdrop-blur sm:-mx-6 sm:px-6 lg:hidden">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            id={`${id}-${t.key}`}
            aria-selected={tab === t.key}
            aria-controls={`${id}-panel-${t.key}`}
            onClick={() => choose(t.key)}
            className={cn(
              "relative h-11 flex-1 text-sm font-medium transition-colors",
              tab === t.key ? "text-ink after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-ink" : "text-muted hover:text-ink",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="grid items-start gap-4 lg:max-[1359px]:grid-cols-[296px_minmax(0,1fr)] lg:max-[1359px]:[grid-template-areas:'about_activity'_'linked_activity'] min-[1360px]:grid-cols-[296px_minmax(0,1fr)_312px] min-[1360px]:[grid-template-areas:'about_activity_linked'] 2xl:grid-cols-[320px_minmax(0,1fr)_340px]">
        <div id={`${id}-panel-details`} data-zone="about" className={cn("min-w-0 space-y-3 lg:[grid-area:about]", tab !== "details" && "max-lg:hidden")}>
          {about}
        </div>
        <div id={`${id}-panel-activity`} data-zone="activity" className={cn("min-w-0 space-y-3 lg:[grid-area:activity] lg:max-[1359px]:row-span-2", tab !== "activity" && "max-lg:hidden")}>
          {activity}
        </div>
        <div id={`${id}-panel-overview`} data-zone="linked" className={cn("min-w-0 space-y-3 lg:[grid-area:linked]", tab !== "overview" && "max-lg:hidden")}>
          {linked}
        </div>
      </div>
    </>
  );
}

const cardsKey = (userId: string) => `asr:contact-cards:${userId}`;

/**
 * A right-column card (Deals, Appointments…): icon, title, count, its own "+" and a chevron that folds it away. Folded
 * cards are remembered per person; the content stays on the page (hidden), so nothing has to load again.
 */
export function LinkedCard({
  id,
  userId,
  title,
  icon,
  meta,
  actions,
  defaultOpen = true,
  children,
  testId,
}: {
  id: string;
  userId: string;
  title: string;
  icon: ReactNode;
  /** Shown after the title: "1 upcoming", "₹1,24,000 spent". */
  meta?: ReactNode;
  actions?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
  testId?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  useEffect(() => {
    const saved = readStore<Record<string, boolean>>(cardsKey(userId), {});
    if (typeof saved[id] === "boolean") setOpen(saved[id]);
  }, [id, userId]);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    writeStore(cardsKey(userId), { ...readStore<Record<string, boolean>>(cardsKey(userId), {}), [id]: next });
  };
  const bodyId = useId();
  return (
    <section className="rounded-xl border border-line bg-surface shadow-xs" data-card={id} data-testid={testId}>
      <div className="flex items-center gap-1 py-1.5 pr-2 pl-4">
        <h2 className="min-w-0 flex-1">
          <button type="button" onClick={toggle} aria-expanded={open} aria-controls={bodyId} className="flex w-full min-w-0 items-center gap-2 py-1.5 text-left">
            <span className="shrink-0 text-muted [&_svg]:size-4" aria-hidden>
              {icon}
            </span>
            <span className="truncate text-sm font-semibold text-ink">{title}</span>
            {meta !== undefined && meta !== null && meta !== "" ? <span className="truncate text-sm font-normal text-muted">{meta}</span> : null}
          </button>
        </h2>
        {actions}
        <button type="button" tabIndex={-1} aria-hidden onClick={toggle} className="grid size-8 shrink-0 place-items-center rounded-md text-muted hover:bg-surface-muted hover:text-ink">
          <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
        </button>
      </div>
      <div id={bodyId} hidden={!open} className="border-t border-line">
        {children}
      </div>
    </section>
  );
}

/** A small "copy" button next to an email or phone. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          toast.success("Copied.");
          setTimeout(() => setDone(false), 1500);
        } catch {
          toast.error("Couldn't copy. Select it and copy instead.");
        }
      }}
      className="grid size-6 place-items-center rounded-md text-subtle opacity-70 transition hover:bg-surface-muted hover:text-ink hover:opacity-100 focus-visible:opacity-100"
    >
      {done ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
    </button>
  );
}

/**
 * The phone's action bar, fixed to the bottom edge above the home indicator: Message, Call, WhatsApp, Note and More
 * (Email, Book, Task, Block, Delete). The page leaves room under its content so the bar never covers it.
 */
export function MobileActionBar({
  messageAction,
  phone,
  can,
}: {
  /** Opens the conversation (a server action), when the person has Conversations. */
  messageAction: (() => Promise<void>) | null;
  phone: string | null;
  can: { whatsapp: boolean; email: boolean; book: boolean; block: boolean; blocked: boolean; remove: boolean };
}) {
  const [more, setMore] = useState(false);
  const item = "flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-medium [&_svg]:size-5";
  const run = (a: RecordAction) => {
    setMore(false);
    emitRecord(a);
  };
  return (
    <>
      <nav
        aria-label="Contact actions"
        data-testid="contact-action-bar"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 gap-1.5 border-t border-line bg-surface/95 px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur lg:hidden print:hidden"
      >
        {messageAction ? (
          <form action={messageAction} className="contents">
            <button type="submit" className={cn(item, "bg-action text-on-action")}>
              <MessagesSquare /> Message
            </button>
          </form>
        ) : (
          <button type="button" className={cn(item, "text-ink")} onClick={() => run({ type: "compose", tab: "note" })}>
            <StickyNote /> Note
          </button>
        )}
        {phone ? (
          <a href={`tel:${phone.replace(/\s/g, "")}`} className={cn(item, "border border-line text-ink")}>
            <Phone /> Call
          </a>
        ) : (
          <button type="button" className={cn(item, "border border-line text-ink")} onClick={() => run({ type: "compose", tab: "call" })}>
            <Phone /> Call
          </button>
        )}
        <button type="button" disabled={!can.whatsapp} className={cn(item, "border border-line text-ink disabled:opacity-50")} onClick={() => run({ type: "compose", tab: "whatsapp" })}>
          <MessageCircle /> WhatsApp
        </button>
        {messageAction ? (
          <button type="button" className={cn(item, "border border-line text-ink")} onClick={() => run({ type: "compose", tab: "note" })}>
            <StickyNote /> Note
          </button>
        ) : (
          <button type="button" disabled={!can.email} className={cn(item, "border border-line text-ink disabled:opacity-50")} onClick={() => run({ type: "compose", tab: "email" })}>
            <Mail /> Email
          </button>
        )}
        <button type="button" className={cn(item, "border border-line text-ink")} onClick={() => setMore(true)} aria-haspopup="dialog">
          <MoreHorizontal /> More
        </button>
      </nav>
      <Dialog open={more} onOpenChange={setMore} title="More actions">
        <div className="grid gap-1">
          {can.email ? <SheetButton onClick={() => run({ type: "compose", tab: "email" })}>Send an email</SheetButton> : null}
          {can.book ? <SheetButton onClick={() => run({ type: "book" })}>Book a meeting</SheetButton> : null}
          <SheetButton onClick={() => run({ type: "compose", tab: "task" })}>Create a task</SheetButton>
          <SheetButton onClick={() => run({ type: "compose", tab: "call" })}>Log a call</SheetButton>
          {can.block ? <SheetButton onClick={() => run({ type: "block" })}>{can.blocked ? "Unblock messages" : "Block messages"}</SheetButton> : null}
          {can.remove ? (
            <SheetButton danger onClick={() => run({ type: "delete" })}>
              Delete contact…
            </SheetButton>
          ) : null}
        </div>
      </Dialog>
    </>
  );
}

function SheetButton({ children, onClick, danger }: { children: ReactNode; onClick: () => void; danger?: boolean }) {
  return (
    <button type="button" onClick={onClick} className={cn("flex min-h-11 items-center rounded-lg px-3 text-left text-sm font-medium hover:bg-surface-muted", danger ? "text-danger" : "text-ink")}>
      {children}
    </button>
  );
}
