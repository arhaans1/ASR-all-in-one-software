const MEDAL = ["var(--medal-gold, #d4a017)", "var(--medal-silver, #9ca3af)", "var(--medal-bronze, #b45309)"] as const;

/** A rank in a list: a ribboned gold, silver or bronze medal for the first three, else the number (a dash without one). */
export function RankMark({ rank }: { rank: number | null }) {
  if (rank === null)
    return (
      <span className="w-8 shrink-0 text-center text-sm text-[var(--muted)]">
        <span aria-hidden="true">–</span>
        <span className="sr-only">Not ranked yet</span>
      </span>
    );
  if (rank > 3) return <span className="w-8 shrink-0 text-center text-sm font-bold text-[var(--muted)] tabular-nums">{rank}</span>;
  return (
    <span data-medal={rank} className="flex w-8 shrink-0 justify-center">
      <span className="sr-only">Rank {rank}</span>
      <svg viewBox="0 0 28 32" className="h-8 w-7" aria-hidden="true" focusable="false">
        <path d="M6 1H12L16 12H10ZM22 1H16L12 12H18Z" fill="var(--primary)" />
        <circle cx="14" cy="20" r="11" fill={MEDAL[rank - 1]} />
        <circle cx="14" cy="20" r="8.2" fill="none" stroke="#fff" strokeOpacity="0.55" strokeWidth="1.2" />
        <text x="14" y="20.5" textAnchor="middle" dominantBaseline="central" fontSize="11" fontWeight="800" fill="#fff">
          {rank}
        </text>
      </svg>
    </span>
  );
}

/** The points coin beside a number of points. */
export function Coin({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" className={`shrink-0 ${className}`} aria-hidden="true" focusable="false">
      <circle cx="10" cy="10" r="9" fill="var(--medal-gold, #d4a017)" />
      <circle cx="10" cy="10" r="6.6" fill="none" stroke="#fff" strokeOpacity="0.6" strokeWidth="1.1" />
      <path d="M10 5.6 11.3 8.5 14.4 8.8 12 10.8 12.8 13.9 10 12.2 7.2 13.9 8 10.8 5.6 8.8 8.7 8.500Z" fill="#fff" />
    </svg>
  );
}
