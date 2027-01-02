"use client";

import { Check, ChevronDown, Loader2, Merge, Search, UserRound } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useId, useRef, useState, useTransition, type ComponentProps, type ReactNode } from "react";
import { toast } from "sonner";
import type { ContactEditField } from "@asr/core";
import { typedPhoneError } from "@asr/core/phone-typed";
import { Button, buttonClass } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Dialog } from "@/components/ui/overlay";
import { ContactFieldSections, hideEmptyKey, openFieldGroup } from "@/components/contact-field-sections";
import { mergeSameContactAction, setContactDndAction, setLeadScoreAction } from "../actions";
import { readStore, writeStore } from "./record-events";
import { saveContactFieldAction } from "./record-actions";

type Saving = "idle" | "saving" | "saved";
type AboutState = { search: string; hideEmpty: boolean; saving: Saving; track: <T>(p: Promise<T>) => Promise<T> };
const AboutContext = createContext<AboutState>({ search: "", hideEmpty: false, saving: "idle", track: (p) => p });
export const useAbout = () => useContext(AboutContext);

const sectionsKey = (userId: string) => `asr:contact-about:${userId}`;

/**
 * The About column (docs/CONTACTS.md "Contact page"): one search box and "Hide empty" for every section, and the
 * "Auto-saved" mark that follows each change. The custom-field groups below read the same search (AboutFieldSections).
 */
export function AboutColumn({ userId, children }: { userId: string; children: ReactNode }) {
  const [search, setSearch] = useState("");
  const [hideEmpty, setHideEmpty] = useState(false);
  const [saving, setSaving] = useState<Saving>("idle");
  const pending = useRef(0);
  useEffect(() => setHideEmpty(readStore(hideEmptyKey(userId), false)), [userId]);
  const track = async <T,>(p: Promise<T>) => {
    pending.current += 1;
    setSaving("saving");
    try {
      return await p;
    } finally {
      pending.current -= 1;
      if (pending.current === 0) setSaving("saved");
    }
  };
  return (
    <AboutContext.Provider value={{ search, hideEmpty, saving, track }}>
      <div className="rounded-xl border border-line bg-surface p-3 shadow-xs">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search fields"
            aria-label="Search fields"
            data-field-search
            className="h-9 w-full rounded-lg border border-control-border bg-surface pr-3 pl-8 text-sm text-ink outline-none placeholder:text-subtle focus:border-brand focus:ring-3 focus:ring-brand/15"
          />
        </div>
        <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
          <label className="inline-flex cursor-pointer items-center gap-2 text-muted select-none">
            <Switch
              checked={hideEmpty}
              onChange={(on) => {
                setHideEmpty(on);
                writeStore(hideEmptyKey(userId), on);
              }}
              label="Hide empty fields"
            />
            Hide empty
          </label>
          <span className="inline-flex items-center gap-1 text-muted" role="status" aria-live="polite" data-testid="autosave-state">
            {saving === "saving" ? (
              <>
                <Loader2 className="size-3.5 animate-spin" /> Saving…
              </>
            ) : (
              <>
                <Check className="size-3.5 text-success" /> Auto-saved
              </>
            )}
          </span>
        </div>
      </div>
      {children}
    </AboutContext.Provider>
  );
}

/** The custom-field groups, filtered by the About column's search box and "Hide empty". */
export function AboutFieldSections(props: Omit<ComponentProps<typeof ContactFieldSections>, "search" | "hideEmpty" | "autoSave">) {
  const { search, hideEmpty, track } = useAbout();
  return <ContactFieldSections {...props} search={search} hideEmpty={hideEmpty} autoSave={track} />;
}

/** A small on/off switch (a checkbox underneath, so labels and keyboards work). */
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <span className="relative inline-flex">
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="peer absolute inset-0 z-10 cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
      <span
        aria-hidden
        className={cn(
          "h-[18px] w-8 rounded-full transition-colors peer-focus-visible:ring-3 peer-focus-visible:ring-brand/25 peer-disabled:opacity-50",
          checked ? "bg-brand" : "bg-line-strong",
        )}
      />
      <span aria-hidden className={cn("pointer-events-none absolute top-0.5 left-0.5 size-3.5 rounded-full bg-white shadow-sm transition-transform", checked && "translate-x-3.5")} />
    </span>
  );
}

/**
 * One section of the About column (Contact info, Lead & source, Messaging preferences, Billing): a card with a header
 * that folds it away, remembered per person. While searching, sections with no matching row hide.
 */
export function AboutSection({ id, userId, title, defaultOpen = true, actions, children }: { id: string; userId: string; title: string; defaultOpen?: boolean; actions?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const { search } = useAbout();
  useEffect(() => {
    const saved = readStore<Record<string, boolean>>(sectionsKey(userId), {});
    if (typeof saved[id] === "boolean") setOpen(saved[id]);
  }, [id, userId]);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    writeStore(sectionsKey(userId), { ...readStore<Record<string, boolean>>(sectionsKey(userId), {}), [id]: next });
  };
  const shown = open || search.trim() !== "";
  const bodyId = useId();
  return (
    <section data-about={id} className="rounded-xl border border-line bg-surface shadow-xs [&:has([data-row])]:[&:not(:has([data-row]:not([hidden])))]:hidden">
      <div className="flex items-center gap-1 pr-2 pl-4">
        <h2 className="min-w-0 flex-1">
          <button type="button" onClick={toggle} aria-expanded={shown} aria-controls={bodyId} className="flex w-full items-center py-3 text-left text-sm font-semibold text-ink">
            {title}
          </button>
        </h2>
        {actions}
        <button type="button" tabIndex={-1} aria-hidden onClick={toggle} className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface-muted hover:text-ink">
          <ChevronDown className={cn("size-4 transition-transform", shown && "rotate-180")} />
        </button>
      </div>
      <div id={bodyId} hidden={!shown} className="border-t border-line px-4 py-2">
        {children}
      </div>
    </section>
  );
}

function matches(search: string, ...texts: (string | null | undefined)[]) {
  const q = search.trim().toLowerCase();
  return !q || texts.some((t) => t?.toLowerCase().includes(q));
}

/** A read-only label / value row. */
export function AboutRow({ label, value, text, children }: { label: string; value?: ReactNode; text?: string | null; children?: ReactNode }) {
  const { search, hideEmpty } = useAbout();
  const plain = text ?? (typeof value === "string" ? value : null);
  const empty = !children && (value === null || value === undefined || value === "");
  const hidden = !matches(search, label, plain) || (hideEmpty && empty);
  return (
    <div data-row className="grid grid-cols-[minmax(0,104px)_minmax(0,1fr)] items-start gap-3 py-1.5 text-sm" hidden={hidden}>
      <span className="pt-0.5 text-muted">{label}</span>
      <div className="min-w-0 break-words text-ink">{children ?? (empty ? <span className="text-subtle">—</span> : value)}</div>
    </div>
  );
}

/**
 * A standard field that saves itself: on Enter or when you leave it, if it changed. The toast offers Undo, which
 * puts the old value back. Esc puts back what was there before you started typing.
 */
export function InlineField({
  subAccountId,
  contactId,
  field,
  label,
  value,
  type = "text",
  disabled,
  after,
  canMerge,
}: {
  subAccountId: string;
  contactId: string;
  field: ContactEditField;
  label: string;
  value: string;
  type?: "text" | "email" | "tel";
  disabled?: boolean;
  /** Shown after the box: copy buttons. */
  after?: ReactNode;
  /** Email and phone: may merge with the contact that already has the value typed (edit and delete contacts). */
  canMerge?: boolean;
}) {
  const router = useRouter();
  const { search, hideEmpty, track } = useAbout();
  // The contact that already has the number or email typed here.
  const [taken, setTaken] = useState<{ contactId: string; message: string; value: string } | null>(null);
  const [draft, setDraft] = useState(value);
  const [saved, setSavedState] = useState(value);
  // The toast's Undo runs later, so it reads what's saved now from here (not the value when the toast was made).
  const savedRef = useRef(value);
  const setSaved = (v: string) => {
    savedRef.current = v;
    setSavedState(v);
  };
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  useEffect(() => {
    setDraft(value);
    setSaved(value);
  }, [value]);
  const save = async (next: string, undo = false) => {
    if (next.trim() === savedRef.current.trim()) {
      setTaken(null);
      return setDraft(savedRef.current);
    }
    const wrong = field === "phone" ? typedPhoneError(next) : null;
    if (wrong) {
      setError(wrong);
      toast.error(wrong);
      return;
    }
    const res = await track(saveContactFieldAction(subAccountId, contactId, field, next));
    if (!res.ok) {
      setTaken(res.ref ? { contactId: res.ref, message: res.error, value: next } : null);
      setError(res.error);
      toast.error(res.error);
      return;
    }
    setError(null);
    setTaken(null);
    setSaved(res.data.value);
    setDraft(res.data.value);
    router.refresh();
    if (undo) return void toast.success(`${label} put back.`);
    const previous = res.data.previous;
    toast.success(`${label} saved.`, { action: { label: "Undo", onClick: () => void save(previous, true) } });
  };
  const hidden = !matches(search, label, draft) || (hideEmpty && !draft);
  return (
    <div data-row hidden={hidden} className="grid grid-cols-[minmax(0,104px)_minmax(0,1fr)] items-center gap-3 py-0.5 text-sm">
      <label htmlFor={id} className="text-muted">
        {label}
      </label>
      <div className="flex min-w-0 items-center">
        <input
          id={id}
          type={type}
          value={draft}
          disabled={disabled}
          placeholder={disabled ? "—" : `Add ${label.toLowerCase()}`}
          aria-invalid={error ? true : undefined}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void save(draft)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              (e.target as HTMLInputElement).blur();
            }
            if (e.key === "Escape") {
              setDraft(saved);
              setError(null);
              setTaken(null);
              requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
            }
          }}
          className={cn(
            "h-8 w-full min-w-0 truncate rounded-md border border-transparent bg-transparent px-2 text-sm text-ink outline-none -ml-2 placeholder:text-subtle hover:border-line focus:border-brand focus:bg-surface focus:ring-3 focus:ring-brand/15 disabled:hover:border-transparent",
            error && "border-danger",
          )}
        />
        {after}
      </div>
      {taken ? (
        <TakenNotice subAccountId={subAccountId} contactId={contactId} taken={taken} phone={field === "phone" ? taken.value : null} canMerge={Boolean(canMerge)} />
      ) : null}
    </div>
  );
}

/** Under Email or Phone, when another contact has what was typed: whose it is, with Open contact and Merge. */
function TakenNotice({ subAccountId, contactId, taken, phone, canMerge }: { subAccountId: string; contactId: string; taken: { contactId: string; message: string }; phone: string | null; canMerge: boolean }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [pending, start] = useTransition();
  const merge = () =>
    start(async () => {
      const res = await mergeSameContactAction(subAccountId, contactId, taken.contactId, phone);
      if (!res.ok) return void toast.error(res.error);
      toast.success("Merged into one contact.");
      setAsking(false);
      if (res.data.contactId === contactId) router.refresh();
      else router.replace(`/s/${subAccountId}/contacts/${res.data.contactId}`);
    });
  return (
    <div role="alert" data-testid="taken-notice" className="col-span-2 mt-1 mb-2 rounded-lg border border-line bg-surface-muted/60 p-2.5 text-sm text-ink">
      <p>{taken.message} It wasn&apos;t saved here.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Link href={`/s/${subAccountId}/contacts/${taken.contactId}`} className={buttonClass("secondary", "sm")}>
          <UserRound /> Open contact
        </Link>
        {canMerge ? (
          <Button variant="secondary" size="sm" onClick={() => setAsking(true)}>
            <Merge /> Merge
          </Button>
        ) : null}
      </div>
      <Dialog
        open={asking}
        onOpenChange={setAsking}
        title="Merge these two contacts?"
        description="They become one contact with everything from both: courses, community, orders, deals, messages, notes and the rest. The email they sign in with stays the main one and the other still works. Nothing is sent and no automation starts. This can't be undone."
      >
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setAsking(false)}>
            Cancel
          </Button>
          <Button disabled={pending} onClick={merge}>
            <Merge /> Merge
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

/** The lead score, saved as you leave the box. */
export function LeadScoreField({ subAccountId, contactId, score, disabled }: { subAccountId: string; contactId: string; score: number; disabled: boolean }) {
  const router = useRouter();
  const { search, track } = useAbout();
  const [draft, setDraft] = useState(String(score));
  useEffect(() => setDraft(String(score)), [score]);
  const save = async (next: string) => {
    if (next === String(score) || next.trim() === "") return setDraft(String(score));
    const form = new FormData();
    form.set("score", next);
    const res = await track(setLeadScoreAction(subAccountId, contactId, undefined, form));
    if (res?.error) return void toast.error(res.error);
    toast.success("Lead score saved.");
    router.refresh();
  };
  return (
    <div data-row hidden={!matches(search, "Lead score", draft)} className="grid grid-cols-[minmax(0,104px)_minmax(0,1fr)] items-center gap-3 py-0.5 text-sm">
      <label htmlFor="contact-lead-score" className="text-muted">
        Lead score
      </label>
      <input
        id="contact-lead-score"
        type="number"
        step={1}
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void save(draft)}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        className="-ml-2 h-8 w-24 rounded-md border border-transparent bg-transparent px-2 text-sm text-ink tabular-nums outline-none hover:border-line focus:border-brand focus:bg-surface focus:ring-3 focus:ring-brand/15 disabled:hover:border-transparent"
      />
    </div>
  );
}

/**
 * Messaging preferences: Email and WhatsApp, each Allowed or Do not disturb, saved as you flip them. A STOP reply
 * turns it on by itself; START turns it off.
 */
export function DndSwitches({ subAccountId, contactId, channels, disabled }: { subAccountId: string; contactId: string; channels: string[]; disabled: boolean }) {
  const router = useRouter();
  const { search, track } = useAbout();
  const [on, setOn] = useState(channels);
  const [pending, start] = useTransition();
  useEffect(() => setOn(channels), [channels]);
  const flip = (ch: "email" | "whatsapp", dnd: boolean) => {
    const next = dnd ? [...new Set([...on, ch])] : on.filter((c) => c !== ch);
    setOn(next);
    start(async () => {
      const form = new FormData();
      for (const c of next) form.append("dnd", c);
      const res = await track(setContactDndAction(subAccountId, contactId, undefined, form));
      if (res?.error) {
        setOn(on);
        return void toast.error(res.error);
      }
      toast.success(dnd ? `Do not disturb on for ${ch === "email" ? "email" : "WhatsApp"}.` : `${ch === "email" ? "Email" : "WhatsApp"} allowed again.`);
      router.refresh();
    });
  };
  return (
    <>
      {(["email", "whatsapp"] as const).map((ch) => {
        const label = ch === "email" ? "Email" : "WhatsApp";
        const dnd = on.includes(ch);
        return (
          <div key={ch} data-row hidden={!matches(search, label, "do not disturb", "messaging")} className="flex items-center justify-between gap-3 py-1.5 text-sm">
            <span className="text-muted">{label}</span>
            <span className="flex items-center gap-2.5">
              <span
                className={cn(
                  "inline-flex h-6 items-center rounded-full px-2 text-xs font-medium",
                  dnd ? "bg-warning/12 text-warning" : "bg-success/12 text-success",
                )}
              >
                {dnd ? "Do not disturb" : "Allowed"}
              </span>
              <Switch checked={dnd} onChange={(v) => flip(ch, v)} label={`Do not disturb: ${label}`} disabled={disabled || pending} />
            </span>
          </div>
        );
      })}
    </>
  );
}

/** "View all UTMs" under Lead & source: opens Tracking details with its technical details, and scrolls to it. */
export function ViewTrackingLink() {
  const { search } = useAbout();
  return (
    <p data-row hidden={!matches(search, "tracking", "utm")} className="pt-1 pb-2 text-xs text-muted">
      Tracking details are read-only.{" "}
      <button type="button" onClick={() => openFieldGroup("tracking", true)} className="font-medium text-brand hover:underline">
        View all UTMs
      </button>
    </p>
  );
}
