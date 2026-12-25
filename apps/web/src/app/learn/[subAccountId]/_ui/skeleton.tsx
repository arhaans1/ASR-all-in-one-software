import { card, PortalCanvas } from "./ui";

/**
 * What a portal tab shows while it loads (docs/COURSES.md "Portal on phones"): the header and tabs in their places and
 * grey shapes where the content will be, so nothing jumps when it arrives. Neutral, without the business's name or
 * colour (the loading screen comes before the page's data).
 */
export function PortalSkeleton({ kind }: { kind: "feed" | "grid" | "list" | "lesson" }) {
  const bar = "animate-pulse rounded-full bg-black/[0.07]";
  const block = "animate-pulse rounded-xl bg-black/[0.06]";
  return (
    <div aria-busy="true" aria-label="Loading" data-portal-canvas className="min-h-dvh">
      <div className="sticky top-0 z-30 border-b border-black/[0.07] bg-white/90 pt-[env(safe-area-inset-top)] backdrop-blur-md">
        <div className="border-b border-black/[0.06]">
          <div className="mx-auto flex h-14 max-w-5xl items-center gap-2.5 px-4 sm:px-6">
            <span className={`${block} size-8 rounded-lg`} />
            <span className={`${bar} h-3.5 w-28`} />
            <span className="ml-auto flex items-center gap-3">
              <span className={`${bar} size-7`} />
              <span className={`${bar} size-7`} />
              <span className={`${bar} size-8`} />
            </span>
          </div>
        </div>
        <div className="mx-auto flex h-11 max-w-5xl items-center gap-5 overflow-hidden px-5 sm:px-7">
          {[72, 52, 64, 60, 68, 84].map((w, i) => (
            <span key={i} className={`${bar} h-3 shrink-0`} style={{ width: w }} />
          ))}
        </div>
      </div>
      <PortalCanvas width={kind === "feed" ? "max-w-[680px]" : "max-w-5xl"} className="space-y-4">
        {kind === "grid" ? (
          <>
            <span className={`${bar} block h-6 w-32`} />
            <div className="grid grid-cols-1 gap-4 min-[520px]:grid-cols-2 lg:grid-cols-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className={`${card} overflow-hidden`}>
                  <div className="aspect-video animate-pulse bg-black/[0.06]" />
                  <div className="space-y-2.5 p-4">
                    <span className={`${bar} block h-4 w-3/4`} />
                    <span className={`${bar} block h-3 w-1/2`} />
                    <span className={`${bar} mt-4 block h-1.5 w-full`} />
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : kind === "lesson" ? (
          <div className={`${card} overflow-hidden`}>
            <div className="aspect-video animate-pulse bg-black/[0.06]" />
            <div className="space-y-3 p-5">
              <span className={`${bar} block h-3 w-40`} />
              <span className={`${bar} block h-6 w-3/4`} />
              <span className={`${bar} block h-3 w-full`} />
              <span className={`${bar} block h-3 w-5/6`} />
              <span className={`${block} mt-4 block h-11 w-full sm:w-44`} />
            </div>
          </div>
        ) : kind === "list" ? (
          <>
            <span className={`${bar} block h-6 w-36`} />
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className={`${card} flex items-center gap-3 p-4`}>
                <span className={`${bar} size-11 shrink-0`} />
                <span className="flex-1 space-y-2">
                  <span className={`${bar} block h-3.5 w-1/2`} />
                  <span className={`${bar} block h-3 w-1/3`} />
                </span>
              </div>
            ))}
          </>
        ) : (
          <>
            <div className={`${card} flex items-center gap-3 p-3`}>
              <span className={`${bar} size-10 shrink-0`} />
              <span className={`${bar} h-10 flex-1`} />
            </div>
            {[0, 1].map((i) => (
              <div key={i} className={`${card} space-y-3 p-4`}>
                <div className="flex items-center gap-3">
                  <span className={`${bar} size-10 shrink-0`} />
                  <span className="flex-1 space-y-2">
                    <span className={`${bar} block h-3.5 w-28`} />
                    <span className={`${bar} block h-3 w-20`} />
                  </span>
                </div>
                <span className={`${bar} block h-4 w-2/3`} />
                <span className={`${bar} block h-3 w-full`} />
                <span className={`${bar} block h-3 w-4/5`} />
              </div>
            ))}
          </>
        )}
      </PortalCanvas>
    </div>
  );
}
