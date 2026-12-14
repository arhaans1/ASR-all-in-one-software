"use client";

import type { CustomFieldDef } from "@asr/core";
import { visibleFieldSections, type CustomFieldGroup, type FieldSection } from "@asr/core/custom-field-sections";
import { firstKey, TOUCH_KEYS } from "@asr/core/tracking-fields";
import { ChevronDown, Lock, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { ActionState } from "@/lib/actions";
import { ActionForm, SubmitButton } from "./action-form";
import { CustomFieldInput } from "./custom-field-input";
import { Card, Input } from "./ui";
import { cn } from "./ui/cn";

/** localStorage keys: collapsed sections per person and client account, and the "Hide empty fields" switch. */
export const collapsedKey = (userId: string, subAccountId: string) => `asr:contact-sections:${userId}:${subAccountId}`;
export const hideEmptyKey = (userId: string) => `asr:contact-hide-empty:${userId}`;
/** On the contact page: which groups someone opened or closed (the rest follow the default). */
const openKey = (userId: string, subAccountId: string) => `asr:contact-groups:${userId}:${subAccountId}`;

function readStore<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeStore(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private windows and blocked storage: the page still works, it just won't remember.
  }
}

/**
 * The contact's custom fields, one collapsible card per group in group order (then Ungrouped).
 * Each card saves only its own fields; read-only fields (tracking) are shown, never edited.
 * A search box and "Hide empty fields" filter what's shown.
 */
export function ContactFieldSections({
  sections,
  values,
  display,
  userId,
  subAccountId,
  action,
  defaultHideEmpty = false,
  search: searchProp,
  hideEmpty: hideEmptyProp,
  firstFilledOpen = false,
  autoSave,
}: {
  sections: FieldSection[];
  values: Record<string, unknown>;
  /** How each value reads (formatted on the server), by field key. */
  display: Record<string, string>;
  userId: string;
  subAccountId: string;
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  /** Before the saved choice loads (and in tests). */
  defaultHideEmpty?: boolean;
  /** Set by the contact page's About column, which has its own search box and "Hide empty" (no toolbar here then). */
  search?: string;
  hideEmpty?: boolean;
  /** The contact page: only the first group with a value starts open (each person's own choice is remembered). */
  firstFilledOpen?: boolean;
  /**
   * The contact page: no Save buttons, each group saves itself when a choice changes or a typed field is left (or on
   * Enter), with Undo in the toast. Every save goes through this (the About column's "Saving… / Auto-saved" mark).
   */
  autoSave?: (save: Promise<ActionState>) => Promise<ActionState>;
}) {
  const controlled = searchProp !== undefined;
  const [ownSearch, setSearch] = useState("");
  const [ownHideEmpty, setHideEmpty] = useState(defaultHideEmpty);
  const search = searchProp ?? ownSearch;
  const hideEmpty = hideEmptyProp ?? ownHideEmpty;
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setHideEmpty(readStore(hideEmptyKey(userId), defaultHideEmpty));
    if (firstFilledOpen) setOverrides(readStore(openKey(userId, subAccountId), {}));
    else setOverrides(Object.fromEntries(readStore<string[]>(collapsedKey(userId, subAccountId), []).map((id) => [id, false])));
  }, [userId, subAccountId, defaultHideEmpty, firstFilledOpen]);

  // Groups without any fields (e.g. Tracking details before tracking is on) aren't shown on contacts.
  const withFields = useMemo(() => sections.filter((s) => s.fields.length > 0), [sections]);
  const shown = useMemo(() => visibleFieldSections(withFields, values, { hideEmpty, search, format: (d) => display[d.key] ?? "" }), [withFields, values, hideEmpty, search, display]);
  if (withFields.length === 0) return null;

  const sectionId = (g: CustomFieldGroup | null) => g?.id ?? "ungrouped";
  const filled = (s: FieldSection) => s.fields.some((f) => (display[f.key] ?? "") !== "");
  const firstFilled = withFields.find(filled);
  const isOpen = (id: string) => overrides[id] ?? (!firstFilledOpen || (firstFilled ? sectionId(firstFilled.group) === id : false));
  const toggle = (id: string) => {
    const next = { ...overrides, [id]: !isOpen(id) };
    setOverrides(next);
    if (firstFilledOpen) writeStore(openKey(userId, subAccountId), next);
    else writeStore(collapsedKey(userId, subAccountId), Object.keys(next).filter((k) => next[k] === false));
  };
  const searching = search.trim() !== "";

  return (
    <div className={controlled ? "space-y-3" : "space-y-4"} data-testid="contact-field-sections">
      {controlled ? null : (
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted" aria-hidden />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search fields" aria-label="Search fields" className="pl-8" />
        </div>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={hideEmpty}
            onChange={(e) => {
              setHideEmpty(e.target.checked);
              writeStore(hideEmptyKey(userId), e.target.checked);
            }}
            className="size-4 accent-[var(--brand)]"
          />
          Hide empty fields
        </label>
      </div>
      )}

      {shown.length === 0 && !controlled ? <p className="text-sm text-muted">{searching ? "No fields match your search." : "No filled-in fields."}</p> : null}

      {shown.map((s) => {
        const id = sectionId(s.group);
        // A search opens every matching section.
        const open = searching || isOpen(id);
        const editable = s.fields.filter((f) => !f.readOnly);
        const locked = s.fields.filter((f) => f.readOnly);
        return (
          <section key={id} data-section={s.group?.name ?? "Ungrouped"}>
          <Card className={controlled ? "rounded-xl shadow-xs" : undefined}>
            <button type="button" onClick={() => toggle(id)} aria-expanded={open} className={cn("flex w-full items-center justify-between gap-2 text-left", controlled ? "px-4 py-3" : "px-5 py-3.5")}>
              <span className="text-sm font-semibold text-ink">{s.group?.name ?? "Other details"}</span>
              <ChevronDown className={cn("size-4 text-muted transition", open ? "rotate-180" : "")} aria-hidden />
            </button>
            {/* Closed groups stay on the page (hidden), so their values and inputs are still there. */}
            <div hidden={!open} className={cn("space-y-4 border-t border-line", controlled ? "px-4 pt-3 pb-4" : "px-5 pt-4 pb-5")}>
                {s.group?.systemKey === "tracking" ? <TrackingTouches fields={locked} display={display} /> : null}
                {(s.group?.systemKey === "tracking" ? locked.filter((f) => !TOUCH_SET.has(f.key) && !FIRST_SET.has(f.key)) : locked).length ? (
                  <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
                    {(s.group?.systemKey === "tracking" ? locked.filter((f) => !TOUCH_SET.has(f.key) && !FIRST_SET.has(f.key)) : locked).map((f) => (
                      <div key={f.id} className="contents" data-field={f.key}>
                        <dt className="flex items-center gap-1.5 text-muted">
                          <Lock className="size-3" aria-label="Read-only" /> {f.label}
                        </dt>
                        <dd className="break-words text-ink">{display[f.key] || "—"}</dd>
                      </div>
                    ))}
                  </dl>
                ) : null}
                {editable.length && autoSave ? (
                  <AutoSaveFields action={action} track={autoSave} label={s.group?.name ?? "Other details"} values={values}>
                    {editable.map((def: CustomFieldDef) => (
                      <div key={def.id} data-field={def.key}>
                        <CustomFieldInput def={def} value={values[def.key]} />
                      </div>
                    ))}
                  </AutoSaveFields>
                ) : editable.length ? (
                  <ActionForm action={action} className="space-y-4" successMessage="Saved.">
                    {editable.map((def: CustomFieldDef) => (
                      <div key={def.id} data-field={def.key}>
                        <CustomFieldInput def={def} value={values[def.key]} />
                      </div>
                    ))}
                    <div className="flex justify-end">
                      <SubmitButton size="sm">Save</SubmitButton>
                    </div>
                  </ActionForm>
                ) : null}
            </div>
          </Card>
          </section>
        );
      })}
    </div>
  );
}

/** Typed fields save when they're left (or on Enter); choices (lists, ticks, dates) save as soon as they change. */
const TYPED = new Set(["text", "email", "tel", "number", "url", "time", "datetime-local", "search", "password"]);
const typed = (el: EventTarget) => el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TYPED.has(el.type));
type Snapshot = [string, string][];
const snapshot = (form: HTMLFormElement): Snapshot => [...new FormData(form).entries()].map(([k, v]) => [k, typeof v === "string" ? v : ""]);
const same = (a: Snapshot | null, b: Snapshot) => JSON.stringify(a) === JSON.stringify(b);

/**
 * One custom-field group that saves itself (docs/CONTACTS.md "Contact page"): the whole group is sent, as with the
 * Save button before, but only when something in it changed. Undo sends the group as it was before that change and
 * shows those values again once the page has them.
 */
function AutoSaveFields({
  action,
  track,
  label,
  values,
  children,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  track: (save: Promise<ActionState>) => Promise<ActionState>;
  label: string;
  values: Record<string, unknown>;
  children: ReactNode;
}) {
  const ref = useRef<HTMLFormElement>(null);
  const saved = useRef<Snapshot | null>(null);
  const undone = useRef(false);
  const [version, setVersion] = useState(0);
  // What's saved now: read from the inputs each time they're (re)drawn.
  useEffect(() => {
    if (ref.current) saved.current = snapshot(ref.current);
  }, [version]);
  // After an Undo, draw the inputs again from the values the server sent back.
  useEffect(() => {
    if (!undone.current) return;
    undone.current = false;
    setVersion((v) => v + 1);
  }, [values]);

  const send = async (next: Snapshot, previous: Snapshot, undo: boolean) => {
    const form = new FormData();
    for (const [k, v] of next) form.append(k, v);
    saved.current = next;
    const res = await track(action(undefined, form));
    if (res?.error) {
      saved.current = previous;
      toast.error(res.error);
      return;
    }
    if (undo) {
      undone.current = true;
      toast.success(`${label}: change undone.`);
      return;
    }
    toast.success(`${label} saved.`, { action: { label: "Undo", onClick: () => void send(previous, next, true) } });
  };
  const check = () => {
    const form = ref.current;
    if (!form || !saved.current) return;
    const next = snapshot(form);
    if (same(saved.current, next)) return;
    void send(next, saved.current, false);
  };

  return (
    <form
      key={version}
      ref={ref}
      className="space-y-4"
      data-autosave
      onSubmit={(e) => {
        e.preventDefault();
        check();
      }}
      onChange={(e) => {
        if (!typed(e.target)) check();
      }}
      onBlur={(e) => {
        if (typed(e.target)) check();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target instanceof HTMLInputElement && typed(e.target)) {
          e.preventDefault();
          check();
        }
      }}
    >
      {children}
    </form>
  );
}

const TOUCH_SET = new Set<string>(TOUCH_KEYS);
const FIRST_SET = new Set<string>(TOUCH_KEYS.map(firstKey));

/**
 * Tracking details: the first and the latest touch side by side (UTMs, ad ids, click ids), only
 * the rows with a value. The other tracking fields (fbc, fbp, pages, IP, browser) follow as a list.
 */
function TrackingTouches({ fields, display }: { fields: CustomFieldDef[]; display: Record<string, string> }) {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const rows = TOUCH_KEYS.filter((k) => (byKey.has(k) || byKey.has(firstKey(k))) && (display[k] || display[firstKey(k)]));
  if (!rows.length) return null;
  return (
    <table className="w-full text-sm" data-testid="tracking-touches">
      <thead>
        <tr className="text-left text-xs text-muted">
          <th className="py-1 pr-3 font-medium">
            <span className="inline-flex items-center gap-1.5">
              <Lock className="size-3" aria-label="Read-only" /> Touch
            </span>
          </th>
          <th className="py-1 pr-3 font-medium">First touch</th>
          <th className="py-1 font-medium">Latest touch</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((k) => (
          <tr key={k} className="border-t border-line align-top" data-field={k}>
            <td className="py-1.5 pr-3 text-muted">{byKey.get(k)?.label ?? k}</td>
            <td className="py-1.5 pr-3 break-all text-ink">{display[firstKey(k)] || "—"}</td>
            <td className="py-1.5 break-all text-ink">{display[k] || "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
