/**
 * The loading spinner (brand colour, subtle). `delay` fades it in after ~150 ms so quick loads don't flicker; used by
 * the navigation overlay and by every loading.tsx (RouteLoading).
 */
export function Spinner({ delay = false, label = "Loading" }: { delay?: boolean; label?: string }) {
  return (
    <div role="status" aria-live="polite" className={`flex flex-col items-center gap-3 ${delay ? "animate-[asr-fade-in_200ms_ease-out_150ms_both]" : "animate-[asr-fade-in_150ms_ease-out_both]"}`}>
      <span className="relative block size-10" aria-hidden>
        <span className="absolute inset-0 rounded-full border-[3px] border-brand/15" />
        <span className="absolute inset-0 animate-spin rounded-full border-[3px] border-transparent border-t-brand [animation-duration:700ms]" />
      </span>
      <span className="sr-only">{label}…</span>
    </div>
  );
}
