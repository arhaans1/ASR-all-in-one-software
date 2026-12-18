import { REACTION_LABELS, isReaction } from "@asr/core";
import { Heart } from "lucide-react";

/**
 * A post's reactions for the team (docs/COMMUNITY.md "Reactions"): every kind with its count, e.g. "❤️ 2 🎉 1", or a
 * plain 0 heart when there are none.
 */
export function ReactionCounts({ reactions }: { reactions: { emoji: string; n: number }[] }) {
  const shown = reactions.filter((r) => isReaction(r.emoji) && r.n > 0);
  const total = shown.reduce((n, r) => n + r.n, 0);
  if (!total) {
    return (
      <span className="inline-flex items-center gap-1" aria-label="No reactions">
        <Heart className="size-3.5" aria-hidden="true" /> 0
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-2" aria-label={`${total} ${total === 1 ? "reaction" : "reactions"}: ${shown.map((r) => `${r.n} ${REACTION_LABELS[r.emoji as keyof typeof REACTION_LABELS].label}`).join(", ")}`}>
      {shown.map((r) => (
        <span key={r.emoji} className="inline-flex items-center gap-0.5" title={REACTION_LABELS[r.emoji as keyof typeof REACTION_LABELS].label}>
          <span aria-hidden="true">{REACTION_LABELS[r.emoji as keyof typeof REACTION_LABELS].emoji}</span>
          <span aria-hidden="true">{r.n}</span>
        </span>
      ))}
    </span>
  );
}
