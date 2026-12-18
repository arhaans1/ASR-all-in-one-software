/** A conversation loading beside the list: header and a few message shapes (never a spinner on a blank page). */
export default function Loading() {
  const shape = "animate-pulse rounded-2xl bg-[var(--surface-alt)] motion-reduce:animate-none";
  return (
    <div aria-busy="true" aria-label="Loading" className="fixed inset-0 z-40 flex flex-col bg-[var(--bg)] pt-[env(safe-area-inset-top)] lg:relative lg:inset-auto lg:z-auto lg:h-full lg:rounded-[var(--radius-card,16px)] lg:border lg:border-[var(--border)] lg:bg-[var(--surface)] lg:pt-0">
      <div className="flex h-16 items-center gap-3 border-b border-[var(--border)] px-4">
        <span className={`${shape} size-11 rounded-full`} />
        <span className={`${shape} h-3.5 w-36`} />
      </div>
      <div className="flex-1 space-y-3 p-4">
        {[52, 36, 64, 44, 30].map((w, i) => (
          <div key={i} className={`flex ${i % 2 ? "justify-end" : "justify-start"}`}>
            <span className={`${shape} h-10`} style={{ width: `${w}%` }} />
          </div>
        ))}
      </div>
      <div className="border-t border-[var(--border)] p-3">
        <span className={`${shape} block h-11 rounded-full`} />
      </div>
    </div>
  );
}
