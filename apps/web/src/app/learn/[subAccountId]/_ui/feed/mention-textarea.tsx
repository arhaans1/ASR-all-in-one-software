"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { mentionSearchAction } from "./actions";

/**
 * A textarea with @mention suggestions (docs/COMMUNITY.md "Mentions"): typing "@" and a few letters lists people from
 * the Members tab; picking one writes "@Name ", which is how mentions are found (the name as shown on posts). Arrow
 * keys and Enter pick, Escape closes; the list is announced to screen readers.
 */
type Props = Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "onChange" | "value"> & { sub: string; value: string; onValueChange: (v: string) => void };

export const MentionTextarea = forwardRef<HTMLTextAreaElement, Props>(function MentionTextarea({ sub, value, onValueChange, className, ...rest }, outer) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(outer, () => ref.current!);
  const [query, setQuery] = useState<{ q: string; at: number } | null>(null);
  const [people, setPeople] = useState<{ contact_id: string; name: string }[]>([]);
  const [active, setActive] = useState(0);
  const listId = useRef(`mentions-${Math.random().toString(36).slice(2)}`).current;

  useEffect(() => {
    if (!query || query.q.length < 1) return void setPeople([]);
    let live = true;
    const t = setTimeout(async () => {
      const found = await mentionSearchAction(sub, query.q).catch(() => []);
      if (live) {
        setPeople(found);
        setActive(0);
      }
    }, 180);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query, sub]);

  function update(next: string, caret: number) {
    onValueChange(next);
    const before = next.slice(0, caret);
    const m = /(^|[^\p{L}\p{N}_])@([\p{L}\p{N}_. ]{0,30})$/u.exec(before);
    // Stop suggesting after two words (a name and an initial) or a line break.
    if (m && m[2]!.split(" ").length <= 2) setQuery({ q: m[2]!.trim(), at: caret - m[2]!.length - 1 });
    else setQuery(null);
  }

  function pick(name: string) {
    const el = ref.current;
    if (!el || !query) return;
    const caret = el.selectionStart ?? value.length;
    const next = `${value.slice(0, query.at)}@${name} ${value.slice(caret)}`;
    onValueChange(next);
    setQuery(null);
    setPeople([]);
    const pos = query.at + name.length + 2;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  }

  const open = !!query && people.length > 0;
  return (
    <div className="relative">
      <textarea
        {...rest}
        ref={ref}
        value={value}
        className={className}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        onChange={(e) => update(e.target.value, e.target.selectionStart ?? e.target.value.length)}
        onBlur={() => setTimeout(() => setQuery(null), 150)}
        onKeyDown={(e) => {
          if (!open) return rest.onKeyDown?.(e);
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => (a + (e.key === "ArrowDown" ? 1 : people.length - 1)) % people.length);
          } else if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault();
            pick(people[active]!.name);
          } else if (e.key === "Escape") {
            e.preventDefault();
            setQuery(null);
          }
        }}
      />
      {open ? (
        <ul id={listId} role="listbox" aria-label="People to mention" className="absolute left-0 z-30 mt-1 max-h-56 w-64 overflow-auto rounded-[var(--radius-control,12px)] border border-[var(--border)] bg-[var(--surface)] p-1 shadow-lg">
          {people.map((p, i) => (
            <li
              key={p.contact_id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(p.name);
              }}
              className={`flex min-h-11 cursor-pointer items-center rounded-[calc(var(--radius-control,12px)-4px)] px-3 text-sm ${i === active ? "bg-[var(--primary-soft)] text-[var(--text)]" : "text-[var(--text)]"}`}
            >
              @{p.name}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
});
