"use client";

import { COMM_REACTIONS, type CommMessage, type CommPerson } from "@asr/core/comm-hub-client";
import { Plus, SmilePlus } from "lucide-react";
import { useState } from "react";
import { cn } from "@/components/ui";
import { DropdownItem, DropdownMenu } from "@/components/ui/overlay";

const MORE = ["😀", "😍", "🤔", "😮", "😢", "😅", "🙌", "👏", "💪", "🤝", "👌", "👎", "💯", "🚀", "⭐", "💡", "⏳", "📌", "❌", "❓", "☕", "🎯", "💰", "🥳"];

export type ReactFn = (m: CommMessage, emoji: string, on: boolean) => void;
const mineOn = (m: CommMessage, emoji: string, me: string) => !!m.reactions.find((r) => r.emoji === emoji)?.users.includes(me);

/** "React" beside a message (docs/COMM-HUB.md "How messages look"). */
export function ReactionPicker({ m, me, onReact, end }: { m: CommMessage; me: string; onReact: ReactFn; end: boolean }) {
  return (
    <DropdownMenu
      align={end ? "end" : "start"}
      trigger={<button type="button" className="rounded-full p-1.5 text-bubble-meta hover:bg-ink/10 hover:text-ink" aria-label="Add a reaction" title="React"><SmilePlus className="size-4" /></button>}
    >
      <div className="grid grid-cols-8 gap-0.5" data-reaction-picker>
        {[...COMM_REACTIONS, ...MORE].map((e) => (
          <DropdownItem key={e} onSelect={() => onReact(m, e, !mineOn(m, e, me))}>
            <span className="text-lg leading-none">{e}</span>
          </DropdownItem>
        ))}
      </div>
    </DropdownMenu>
  );
}

/** The emojis on a message, each with how many added it; tap one to add yours or take it back. */
export function Reactions({ m, me, byId, onReact }: { m: CommMessage; me: string; byId: Map<string, CommPerson>; /** Absent: shown, not tappable. */ onReact?: ReactFn }) {
  if (!m.reactions.length || m.deleted) return null;
  return (
    <div className="relative z-[1] -mt-1 flex max-w-full flex-wrap gap-1 px-2 pb-0.5" data-reactions>
      {m.reactions.map((r) => {
        const on = r.users.includes(me);
        const names = r.users.map((u) => (u === me ? "You" : (byId.get(u)?.name ?? "Someone"))).join(", ");
        return (
          <button
            key={r.emoji}
            type="button"
            onClick={() => onReact?.(m, r.emoji, !on)}
            disabled={!onReact}
            aria-pressed={on}
            aria-label={`${r.emoji} ${r.users.length}: ${names}`}
            title={names}
            data-reaction={r.emoji}
            className={cn("inline-flex h-6 items-center gap-1 rounded-full border px-1.5 text-xs tabular-nums", "bg-bubble-other text-ink shadow-xs", on ? "border-chat-accent font-medium" : "border-line enabled:hover:border-line-strong")}
          >
            <span className="text-sm leading-none">{r.emoji}</span> {r.users.length}
          </button>
        );
      })}
    </div>
  );
}

/** The quick emojis on top of a message's long-press menu, the rest behind "+". */
export function QuickReactions({ m, me, onReact }: { m: CommMessage; me: string; onReact: ReactFn }) {
  const [all, setAll] = useState(false);
  const list = all ? [...COMM_REACTIONS, ...MORE] : COMM_REACTIONS.slice(0, 6);
  return (
    <div className={cn("mb-1 border-b border-line pb-1", all ? "grid grid-cols-6 justify-items-center" : "flex justify-between")} data-reaction-picker="quick">
      {list.map((e) => (
        <DropdownItem key={e} onSelect={() => onReact(m, e, !mineOn(m, e, me))} className={cn("size-10 justify-center rounded-full p-0", mineOn(m, e, me) && "bg-brand-soft")}>
          <span className="text-2xl leading-none">{e}</span>
        </DropdownItem>
      ))}
      {all ? null : (
        <DropdownItem keepOpen onSelect={() => setAll(true)} asChild className="size-10 justify-center rounded-full bg-surface-muted p-0">
          <button type="button" aria-label="More emojis"><Plus /></button>
        </DropdownItem>
      )}
    </div>
  );
}
