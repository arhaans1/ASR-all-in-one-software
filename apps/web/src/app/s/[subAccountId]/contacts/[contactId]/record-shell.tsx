"use client";

import { Check, ChevronDown, Copy, Mail, MessageCircle, MessagesSquare, MoreHorizontal, Phone, StickyNote } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Dialog } from "@/components/ui/overlay";
import { cn } from "@/components/ui/cn";
import { emitRecord, readStore, useRecordEvent, writeStore, type RecordAction, type RecordTab } from "./record-events";
import type { SendBlockers } from "./send-blockers";

const TABS: { key: RecordTab; label: string }[] = [
  { key: "activity", label: "Activity" },
  { key: "details", label: "Details" },
  { key: "overview", label: "Overview" },
  { key: "recordings", label: "Recordings" },
];
const TAB_KEY = "asr:contact-tab";

/** The phone tabs' radio ids (one contact page at a time). */
const radioId = (key: RecordTab) => `contact-tab-${key}`;

/**
 * The three parts of the contact page: About (left), Activity (centre) and Linked (right). From 1360px wide they
 * sit side by side; from 1024px About and Linked share the left column; on a phone one shows at a time under the
 * Activity / Details / Overview tabs (`?tab=`, remembered). Each part is in the page once (never copied per size).
 *
 * Call Recordings (docs/NOTETAKER.md) is a fourth phone tab; on a computer it takes the activity's place.
 *
 * The phone tabs are a radio group and CSS shows the chosen part, so a tap works the moment the page is painted,
 * before (and without) its JavaScript; arrow keys move between them. React only follows along: it remembers the
 * choice, puts it in the address and switches to Activity when something opens the composer.
 */
export function RecordZones({ about, activity, linked, recordings, initialTab }: { about: ReactNode; activity: ReactNode; linked: ReactNode; recordings: ReactNode; initialTab: RecordTab | null }) {
  const [tab, setTab] = useState<RecordTab>(initialTab ?? "activity");
  // A tap before the page's JavaScript ran already moved the radio: start from what's checked, else the remembered tab.
  useEffect(() => {
    const checked = TABS.find((t) => (document.getElementById(radioId(t.key)) as HTMLInputElement | null)?.checked)?.key;
    if (checked && checked !== (initialTab ?? "activity")) return void follow(checked);
    if (initialTab) return;
    const saved = readStore<RecordTab | null>(TAB_KEY, null);
    if (saved && TABS.some((t) => t.key === saved)) choose(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab]);
  /** The radio moved (a tap or an arrow key): remember it and put it in the address, after the paint. */
  const follow = (next: RecordTab) => {
    setTab(next);
    writeStore(TAB_KEY, next);
    requestAnimationFrame(() => {
      const url = new URL(window.location.href);
      url.searchParams.set("tab", next);
      window.history.replaceState(window.history.state, "", url);
    });
  };
  /** Switch from code (the composer, the "/" key): check the radio, then follow it. */
  const choose = (next: RecordTab) => {
    const radio = document.getElementById(radioId(next)) as HTMLInputElement | null;
    if (radio) radio.checked = true;
    follow(next);
  };
  useRecordEvent((a: RecordAction) => {
    if (a.type === "compose") choose("activity");
    if (a.type === "tab") choose(a.tab);
  });
  const show = {
    activity: "max-lg:group-has-[#contact-tab-activity:checked]/zones:block",
    details: "max-lg:group-has-[#contact-tab-details:checked]/zones:block",
    overview: "max-lg:group-has-[#contact-tab-overview:checked]/zones:block",
    recordings: "max-lg:group-has-[#contact-tab-recordings:checked]/zones:block",
  } satisfies Record<RecordTab, string>;
  return (
    <div className="group/zones">
      <div
        role="radiogroup"
        aria-label="Contact sections"
        data-testid="contact-tabs"
        className="sticky top-14 z-20 -mx-4 mb-4 flex border-b border-line bg-canvas px-4 sm:-mx-6 sm:px-6 lg:hidden"
      >
        {TABS.map((t) => (
          <div key={t.key} className="relative flex flex-1">
            <input
              type="radio"
              name="contact-tab"
              id={radioId(t.key)}
              value={t.key}
              defaultChecked={(initialTab ?? "activity") === t.key}
              onChange={(e) => e.target.checked && follow(t.key)}
              className="peer sr-only"
            />
            <label
              htmlFor={radioId(t.key)}
              data-tab={t.key}
              className="relative flex h-11 flex-1 cursor-pointer touch-manipulation items-center justify-center text-sm font-medium text-muted select-none peer-checked:text-ink peer-checked:after:absolute peer-checked:after:inset-x-3 peer-checked:after:bottom-0 peer-checked:after:h-0.5 peer-checked:after:rounded-full peer-checked:after:bg-ink peer-focus-visible:rounded-md peer-focus-visible:ring-2 peer-focus-visible:ring-brand hover:text-ink [-webkit-tap-highlight-color:transparent]"
            >
              {t.label}
            </label>
          </div>
        ))}
      </div>
      <div
        data-tab={tab}
        className="grid items-start gap-4 lg:max-[1359px]:grid-cols-[296px_minmax(0,1fr)] lg:max-[1359px]:[grid-template-areas:'about_activity'_'linked_activity'] min-[1360px]:grid-cols-[296px_minmax(0,1fr)_312px] min-[1360px]:[grid-template-areas:'about_activity_linked'] 2xl:grid-cols-[320px_minmax(0,1fr)_340px]"
      >
        <div data-zone="about" className={cn("min-w-0 space-y-3 max-lg:hidden lg:[grid-area:about]", show.details)}>
          {about}
        </div>
        <div data-zone="activity" className={cn("min-w-0 space-y-3 max-lg:hidden lg:[grid-area:activity] lg:max-[1359px]:row-span-2", "max-lg:group-has-[#contact-tab-recordings:checked]/zones:block", show.activity)}>
          {/* On a computer the middle column switches between the activity and the contact's recorded calls. */}
          <div role="group" aria-label="Activity or call recordings" className="flex gap-5 border-b border-line text-sm font-medium max-lg:hidden">
            {([["activity", "Activity"], ["recordings", "Call Recordings"]] as const).map(([key, label]) => {
              const on = (tab === "recordings") === (key === "recordings");
              return (
                <button key={key} type="button" aria-pressed={on} onClick={() => choose(key)} className={cn("-mb-px border-b-2 pt-1 pb-2.5", on ? "border-brand text-ink" : "border-transparent text-muted hover:border-line-strong hover:text-ink")}>
                  {label}
                </button>
              );
            })}
          </div>
          <div className="space-y-3 group-has-[#contact-tab-recordings:checked]/zones:hidden">{activity}</div>
          <div data-zone="recordings" className="hidden group-has-[#contact-tab-recordings:checked]/zones:block">{recordings}</div>
        </div>
        <div data-zone="linked" className={cn("min-w-0 space-y-3 max-lg:hidden lg:[grid-area:linked]", show.overview)}>
          {linked}
        </div>
      </div>
    </div>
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
 * (Email, Book, Task, Log a call, Block, Delete). Email and WhatsApp are always offered; when one can't be used it's
 * greyed out and a tap says why. The page leaves room under its content so the bar never covers it.
 */
export function MobileActionBar({
  messageAction,
  phone,
  send,
  can,
}: {
  /** Opens the conversation (a server action), when the person has Conversations. */
  messageAction: (() => Promise<void>) | null;
  phone: string | null;
  send: SendBlockers;
  can: { book: boolean; block: boolean; blocked: boolean; remove: boolean };
}) {
  const [more, setMore] = useState(false);
  const item = "flex min-h-12 touch-manipulation flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-medium select-none [&_svg]:size-5";
  const run = (a: RecordAction) => {
    setMore(false);
    emitRecord(a);
  };
  const sendItem = (kind: "email" | "whatsapp") => {
    const why = send[kind];
    return (
      <button
        type="button"
        aria-disabled={why ? true : undefined}
        title={why ?? undefined}
        className={cn(item, "border border-line text-ink aria-disabled:opacity-50")}
        onClick={() => (why ? toast.info(why) : run({ type: "compose", tab: kind }))}
      >
        {kind === "email" ? <Mail /> : <MessageCircle />} {kind === "email" ? "Email" : "WhatsApp"}
      </button>
    );
  };
  return (
    <>
      <nav
        aria-label="Contact actions"
        data-testid="contact-action-bar"
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 gap-1.5 border-t border-line bg-surface px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] lg:hidden print:hidden"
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
        {sendItem("whatsapp")}
        {messageAction ? (
          <button type="button" className={cn(item, "border border-line text-ink")} onClick={() => run({ type: "compose", tab: "note" })}>
            <StickyNote /> Note
          </button>
        ) : (
          sendItem("email")
        )}
        <button type="button" className={cn(item, "border border-line text-ink")} onClick={() => setMore(true)} aria-haspopup="dialog">
          <MoreHorizontal /> More
        </button>
      </nav>
      <Dialog open={more} onOpenChange={setMore} title="More actions">
        <div className="grid gap-1">
          <SheetButton onClick={() => run({ type: "compose", tab: "email" })} why={send.email}>
            Send an email
          </SheetButton>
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

/** A row of the phone's More sheet; with `why` it's greyed out and says why under its label. */
function SheetButton({ children, onClick, danger, why }: { children: ReactNode; onClick: () => void; danger?: boolean; why?: string | null }) {
  return (
    <button
      type="button"
      aria-disabled={why ? true : undefined}
      onClick={why ? undefined : onClick}
      className={cn(
        "flex min-h-11 touch-manipulation flex-col items-start justify-center rounded-lg px-3 py-2 text-left text-sm font-medium hover:bg-surface-muted aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent",
        danger ? "text-danger" : "text-ink",
      )}
    >
      <span className={cn(why && "opacity-55")}>{children}</span>
      {why ? <span className="mt-0.5 text-xs font-normal text-muted">{why}</span> : null}
    </button>
  );
}
