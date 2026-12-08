"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { cn, Textarea } from "@/components/ui";

export type MentionPerson = { userId: string; name: string };

/** The "@name" being typed just before the caret, if any (up to three words, e.g. "@Asha R"). */
function mentionAt(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at === -1 || (at > 0 && /[\p{L}\p{N}_]/u.test(before[at - 1]!))) return null;
  const query = before.slice(at + 1);
  if (query.length > 40 || /\n/.test(query) || query.split(" ").length > 3) return null;
  return { start: at, query };
}

/**
 * A comment box where "@" suggests people (agency team and the account's own team). Picking one writes "@Full Name",
 * which the server turns into a mention (an alert in the app and by email). Enter with Ctrl/Cmd sends.
 */
export function MentionTextarea({
  value,
  onChange,
  people,
  onSubmit,
  onCancel,
  placeholder,
  autoFocus,
  label,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  people: MentionPerson[];
  onSubmit: () => void;
  onCancel?: () => void;
  placeholder?: string;
  autoFocus?: boolean;
  label: string;
  className?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [m, setM] = useState<{ start: number; query: string } | null>(null);
  const [pick, setPick] = useState(0);
  const matches = m ? people.filter((p) => p.name.toLowerCase().includes(m.query.toLowerCase())).slice(0, 6) : [];

  function update(v: string, caret: number) {
    onChange(v);
    setM(mentionAt(v, caret));
    setPick(0);
  }
  function choose(p: MentionPerson) {
    if (!m || !ref.current) return;
    const caret = ref.current.selectionStart;
    const next = `${value.slice(0, m.start)}@${p.name} ${value.slice(caret)}`;
    onChange(next);
    setM(null);
    const pos = m.start + p.name.length + 2;
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(pos, pos);
    });
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (matches.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setPick((i) => (i + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        choose(matches[pick]!);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setM(null);
        return;
      }
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      onSubmit();
    } else if (e.key === "Escape" && onCancel) {
      e.preventDefault();
      onCancel();
    }
  }

  return (
    <div className={cn("relative", className)}>
      <Textarea
        ref={ref}
        value={value}
        rows={2}
        autoFocus={autoFocus}
        aria-label={label}
        placeholder={placeholder ?? "Comment, or @mention someone"}
        maxLength={10000}
        onChange={(e) => update(e.target.value, e.target.selectionStart)}
        onKeyDown={onKeyDown}
        onBlur={() => setTimeout(() => setM(null), 150)}
        className="field-sizing-content max-h-60 min-h-16 resize-none text-sm"
      />
      {matches.length ? (
        <ul role="listbox" aria-label="People" className="absolute top-full left-0 z-30 mt-1 w-full overflow-hidden rounded-lg border border-line bg-surface py-1 text-sm shadow-lg">
          {matches.map((p, i) => (
            <li key={p.userId} role="option" aria-selected={i === pick}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(p)}
                className={cn("block w-full px-3 py-1.5 text-left hover:bg-surface-muted", i === pick && "bg-surface-muted")}
              >
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
