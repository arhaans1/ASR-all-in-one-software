"use client";

import { ChevronDown, ChevronLeft, ChevronUp, Keyboard, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { IntentLink as Link } from "@/components/intent-link";
import { cn } from "@/components/ui/cn";
import { Dialog } from "@/components/ui/overlay";
import { LIST_PAGE, listPageHref, mergeListIds, readListContext, writeListContext, type ListContext } from "../list-context";
import { emitRecord, isTyping, type ComposerTab } from "./record-events";
import { contactListPageAction } from "./record-actions";

const SHORTCUTS: [string[], string][] = [
  [["J"], "Next contact"],
  [["K"], "Previous contact"],
  [["N"], "New note"],
  [["T"], "New task"],
  [["C"], "Log a call"],
  [["M"], "Message"],
  [["/"], "Search fields"],
  [["G", "L"], "Back to the list"],
  [["Esc"], "Leave the composer or close a dialog"],
  [["?"], "Show these shortcuts"],
];

const kbd = "inline-flex h-5 min-w-5 items-center justify-center rounded border border-line bg-surface px-1 font-sans text-[11px] font-medium text-muted shadow-[0_1px_0_var(--line)]";

/**
 * The contact page's top bar (docs/CONTACTS.md "Contact page"): "‹ Contacts / name" back to the list view it came
 * from, "3 of 128 in <smart list>" with previous / next (J / K) when it came from the list, and the keyboard
 * shortcuts. Opened from anywhere else (a link, a bookmark), the arrows are left out and ‹ Contacts is the full list.
 */
export function RecordNav({ subAccountId, contactId, name, messageTab }: { subAccountId: string; contactId: string; name: string; messageTab: ComposerTab }) {
  const router = useRouter();
  const [ctx, setCtx] = useState<ListContext | null>(null);
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState(false);
  useEffect(() => setCtx(readListContext(subAccountId)), [subAccountId, contactId]);

  const index = ctx ? ctx.ids.indexOf(contactId) : -1;
  const position = ctx && index >= 0 ? ctx.offset + index : -1;
  const inList = ctx !== null && position >= 0;
  const listHref = inList ? listPageHref(ctx.base, position) : `/s/${subAccountId}/contacts`;
  const hasPrev = inList && position > 0;
  const hasNext = inList && position < ctx.total - 1;

  const go = async (step: 1 | -1) => {
    if (!ctx || !inList || busy) return;
    const target = position + step;
    if (target < 0 || target >= ctx.total) return;
    let next = ctx;
    if (target < next.offset || target >= next.offset + next.ids.length) {
      // Past the ids the list showed: load the list's next (or previous) page.
      const start = step > 0 ? target : Math.max(0, target - LIST_PAGE + 1);
      setBusy(true);
      const res = await contactListPageAction(subAccountId, ctx.query, start);
      setBusy(false);
      if (!res.ok) return void toast.error(res.error);
      next = mergeListIds(ctx, res.data.offset, res.data.ids);
    }
    const id = next.ids[target - next.offset];
    if (!id) return;
    writeListContext(subAccountId, next);
    setCtx(next);
    router.push(`/s/${subAccountId}/contacts/${id}`);
  };

  // The keys. Never while typing; G then L within a second.
  const goRef = useRef(go);
  goRef.current = go;
  const listRef = useRef(listHref);
  listRef.current = listHref;
  useEffect(() => {
    let g = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        const el = document.activeElement as HTMLElement | null;
        if (el?.closest('[data-testid="composer"], [data-zone="about"]') && !document.querySelector("[role=dialog]")) el.blur();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || document.querySelector("[role=dialog]")) return;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (k === "l" && Date.now() - g < 1000) {
        g = 0;
        e.preventDefault();
        return router.push(listRef.current);
      }
      g = k === "g" ? Date.now() : 0;
      const compose = (tab: ComposerTab) => emitRecord({ type: "compose", tab });
      const act: Record<string, () => void> = {
        j: () => void goRef.current(1),
        k: () => void goRef.current(-1),
        n: () => compose("note"),
        t: () => compose("task"),
        c: () => compose("call"),
        m: () => compose(messageTab),
        "/": () => {
          if (window.matchMedia("(max-width: 1023px)").matches) emitRecord({ type: "tab", tab: "details" });
          requestAnimationFrame(() => document.querySelector<HTMLInputElement>("[data-field-search]")?.focus());
        },
        "?": () => setHelp(true),
      };
      const run = act[k];
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, messageTab]);

  const arrow = "inline-flex size-8 items-center justify-center rounded-lg text-muted transition hover:bg-surface-muted hover:text-ink disabled:pointer-events-none disabled:opacity-40";
  return (
    <div className="mb-3 flex min-h-8 items-center justify-between gap-3" data-testid="record-nav">
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-sm">
        <Link href={listHref} className="inline-flex shrink-0 items-center gap-1 text-muted hover:text-ink" data-testid="back-to-list">
          <ChevronLeft className="size-4" /> Contacts
        </Link>
        <span className="text-subtle" aria-hidden>
          /
        </span>
        <span className="truncate font-medium text-ink" aria-current="page">
          {name}
        </span>
      </nav>
      <div className="flex shrink-0 items-center gap-1.5">
        {inList ? (
          <>
            <p className="hidden text-sm text-muted sm:block" data-testid="list-position">
              <span className="tabular-nums">
                {(position + 1).toLocaleString("en-IN")} of {ctx.total.toLocaleString("en-IN")}
              </span>
              {ctx.label ? (
                <>
                  {" "}
                  in <span className="font-medium text-ink">{ctx.label}</span>
                </>
              ) : null}
            </p>
            <span className="text-xs text-muted tabular-nums sm:hidden">
              {(position + 1).toLocaleString("en-IN")}/{ctx.total.toLocaleString("en-IN")}
            </span>
            <div className="ml-1 flex items-center">
              <button type="button" className={arrow} onClick={() => void go(-1)} disabled={!hasPrev || busy} aria-label="Previous contact (K)" title="Previous contact (K)">
                <ChevronUp className="size-4" />
              </button>
              <button type="button" className={arrow} onClick={() => void go(1)} disabled={!hasNext || busy} aria-label="Next contact (J)" title="Next contact (J)">
                {busy ? <Loader2 className="size-4 animate-spin" /> : <ChevronDown className="size-4" />}
              </button>
            </div>
            <span className="hidden items-center gap-1 lg:inline-flex" aria-hidden>
              <kbd className={kbd}>J</kbd>
              <kbd className={kbd}>K</kbd>
            </span>
          </>
        ) : null}
        <button type="button" onClick={() => setHelp(true)} className={cn(arrow, "max-lg:hidden")} aria-label="Keyboard shortcuts (?)" title="Keyboard shortcuts (?)">
          <Keyboard className="size-4" />
        </button>
      </div>
      <Dialog open={help} onOpenChange={setHelp} title="Keyboard shortcuts" description="On a contact, when you're not typing in a field.">
        <dl className="divide-y divide-line text-sm" data-testid="shortcuts">
          {SHORTCUTS.map(([keys, what]) => (
            <div key={what} className="flex items-center justify-between gap-4 py-2">
              <dt className="text-ink">{what}</dt>
              <dd className="flex items-center gap-1">
                {keys.map((key, i) => (
                  <span key={key} className="inline-flex items-center gap-1">
                    {i ? <span className="text-xs text-subtle">then</span> : null}
                    <kbd className={kbd}>{key}</kbd>
                  </span>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </Dialog>
    </div>
  );
}
