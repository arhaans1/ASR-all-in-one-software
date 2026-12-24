import { openReviewRequest } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { rateAction, testimonialAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: "How did we do?" }, robots: { index: false, follow: false } };

const LABELS = ["", "Very poor", "Poor", "Okay", "Good", "Excellent"];

/**
 * The contact's private review page (docs/REPUTATION.md). They rate 1-5; everyone is then offered the review site
 * (no review gating), and anyone can leave private feedback for the team first.
 */
export default async function RatePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const r = await withAnon(getDatabase(), (tx) => openReviewRequest(tx, token));
  if (!r) notFound();
  const business = r.business ?? "us";
  const action = rateAction.bind(null, token);
  return (
    <main data-light-page="" className="flex min-h-dvh items-center justify-center bg-neutral-50 px-4 py-10 text-neutral-900">
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-sm ring-1 ring-black/5">
        {r.rating === null ? (
          <form action={action} className="space-y-5">
            <div>
              <h1 className="text-xl font-semibold">{r.first_name ? `Hi ${r.first_name}, how` : "How"} was your experience with {business}?</h1>
              <p className="mt-1 text-sm text-neutral-600">Tap a star to rate us.</p>
            </div>
            <fieldset className="flex justify-between gap-1" aria-label="Your rating">
              {[1, 2, 3, 4, 5].map((n) => (
                <label key={n} className="flex flex-1 cursor-pointer flex-col items-center gap-1 rounded-xl p-2 text-xs text-neutral-500 has-[:checked]:bg-amber-50 has-[:checked]:text-amber-700">
                  <input type="radio" name="rating" value={n} required className="peer sr-only" />
                  <span aria-hidden className="text-3xl text-neutral-300 peer-checked:text-amber-500">★</span>
                  <span>{n}</span>
                  <span className="sr-only">{LABELS[n]}</span>
                </label>
              ))}
            </fieldset>
            <div>
              <label htmlFor="feedback" className="text-sm font-medium">Anything we could do better? <span className="font-normal text-neutral-500">(optional, only our team sees this)</span></label>
              <textarea id="feedback" name="feedback" rows={3} maxLength={2000} className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-neutral-500 focus:outline-none" />
            </div>
            <button className="w-full rounded-lg bg-neutral-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800">Send</button>
          </form>
        ) : (
          <div className="space-y-5">
            <div>
              <h1 className="text-xl font-semibold">Thank you{r.first_name ? `, ${r.first_name}` : ""}!</h1>
              <p className="mt-1 text-sm text-neutral-600" aria-label={`You rated ${r.rating} out of 5`}>
                You rated {business} <span className="text-amber-500">{"★".repeat(r.rating)}</span>
                <span className="text-neutral-300">{"★".repeat(5 - r.rating)}</span>
              </p>
            </div>
            {r.rating <= 3 && !r.has_feedback ? (
              <form action={action} className="space-y-2">
                <input type="hidden" name="rating" value={r.rating} />
                <label htmlFor="feedback" className="text-sm font-medium">We&apos;re sorry it wasn&apos;t better. What went wrong? <span className="font-normal text-neutral-500">(only our team sees this)</span></label>
                <textarea id="feedback" name="feedback" rows={3} maxLength={2000} required className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-neutral-500 focus:outline-none" />
                <button className="rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium hover:bg-neutral-50">Send to the team</button>
              </form>
            ) : r.has_feedback ? (
              <p className="text-sm text-neutral-600">We&apos;ve passed your note to the team.</p>
            ) : null}
            {!r.has_testimonial ? (
              <form action={testimonialAction.bind(null, token)} className="space-y-2 border-t border-neutral-100 pt-4">
                <label htmlFor="testimonial" className="text-sm font-medium">
                  Want to say a few words others can read? <span className="font-normal text-neutral-500">(optional)</span>
                </label>
                <textarea id="testimonial" name="testimonial" rows={3} maxLength={1000} required className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-neutral-500 focus:outline-none" />
                <label className="flex items-start gap-2 text-sm text-neutral-600">
                  <input type="checkbox" name="publicOk" className="mt-0.5 size-4 accent-neutral-900" />
                  <span>{business} can show my first name, rating and these words on their website.</span>
                </label>
                <button className="rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium hover:bg-neutral-50">Share</button>
              </form>
            ) : (
              <p className="text-sm text-neutral-600">Thanks for your words{r.public_ok ? ` — ${business} may show them on their website` : ""}.</p>
            )}
            {r.has_review_url ? (
              <div className="space-y-2 border-t border-neutral-100 pt-4">
                <p className="text-sm text-neutral-600">Would you also share your experience publicly? It helps others find {business}.</p>
                <a href={`/rate/${encodeURIComponent(token)}/go`} rel="nofollow noopener" className="block w-full rounded-lg bg-neutral-900 px-4 py-2.5 text-center text-sm font-semibold text-white hover:bg-neutral-800">
                  Write a review
                </a>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </main>
  );
}
