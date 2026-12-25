import type { StudentPoll } from "@asr/core";
import { Check } from "lucide-react";
import { plural } from "@/lib/plural";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { pollVoteAction } from "../actions";

const CLOSES = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/**
 * A poll on a team post in the portal (docs/COMMUNITY.md "Polls"): each answer is a button; once the member has voted
 * (or the poll is closed) the results show as bars, and they can change or take back their vote while it's open.
 */
export function PortalPoll({ sub, communityId, poll, color }: { sub: string; communityId: string; poll: StudentPoll; color: string }) {
  // Several answers allowed (Community Phase 2): each answer toggles; mine_list holds all of theirs.
  const mineList = poll.mine_list ?? (poll.mine !== null ? [poll.mine] : []);
  const voted = mineList.length > 0;
  const showResults = voted || poll.closed;
  return (
    <div className="mt-3 space-y-2" role="group" aria-label="Poll">
      {poll.options.map((o, i) => {
        const n = poll.counts[i] ?? 0;
        const pct = poll.total ? Math.round((n / poll.total) * 100) : 0;
        const mine = mineList.includes(i);
        const inner = (
          <>
            {showResults ? <span aria-hidden className="absolute inset-y-0 left-0 rounded-lg opacity-15" style={{ width: `${pct}%`, backgroundColor: color }} /> : null}
            <span className="relative flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5">
                {mine ? <Check className="size-4" style={{ color: "var(--primary-ink)" }} aria-label="Your vote" /> : null}
                {o}
              </span>
              {showResults ? <span className="text-[var(--muted)] tabular-nums">{pct}%</span> : null}
            </span>
          </>
        );
        const cls = `relative block w-full overflow-hidden rounded-lg border px-3 py-2 text-left text-sm ${mine ? "border-current font-medium" : "border-black/10"}`;
        return poll.closed || (mine && !poll.multiple) ? (
          <div key={i} className={cls} style={mine ? { color: "var(--primary-ink)" } : undefined}>
            <span className="text-black">{inner}</span>
          </div>
        ) : (
          <form key={i} action={pollVoteAction.bind(null, sub, communityId, poll.post_id, i)}>
            <button className={`${cls} min-h-11 hover:bg-black/[0.03]`} aria-label={poll.multiple ? `${mine ? "Take back" : "Choose"} ${o}` : `Vote ${o}`} aria-pressed={poll.multiple ? mine : undefined}>
              {inner}
            </button>
          </form>
        );
      })}
      <div className="flex items-center gap-3 text-[13px] text-[var(--muted)]">
        <span>
          {plural(poll.total, "vote")}
          {poll.multiple ? " · Choose any" : ""}
          {poll.closed ? " · Poll closed" : poll.closes_at ? ` · Closes ${CLOSES.format(new Date(poll.closes_at))}` : ""}
        </span>
        {voted && !poll.closed && !poll.multiple ? (
          <form action={pollVoteAction.bind(null, sub, communityId, poll.post_id, null)}>
            <button className="hover:underline">Take back my vote</button>
          </form>
        ) : null}
      </div>
    </div>
  );
}
