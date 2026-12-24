import { publicReviews } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { absolute: "Reviews" }, robots: { index: false, follow: false } };

const monthName = (ym: string) => {
  const [y, m] = ym.split("-").map(Number);
  return y && m ? new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }) : "";
};

/**
 * The reviews widget (docs/REPUTATION.md "Reviews widget"): the reviews a client account chose to show, each one allowed
 * by the customer on their rating page. Signed out (app.public_reviews); meant to be embedded in an iframe.
 */
export default async function ReviewsWidget({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ limit?: string }> }) {
  const { subAccountId } = await params;
  const { limit } = await searchParams;
  const data = await withAnon(getDatabase(), (tx) => publicReviews(tx, subAccountId, Number(limit) || 12));
  if (!data) notFound();
  return (
    <main data-light-page="" className="min-h-dvh bg-transparent px-4 py-6 text-neutral-900">
      <h1 className="sr-only">Reviews of {data.business}</h1>
      {data.reviews.length === 0 ? (
        <p className="text-center text-sm text-neutral-500">No reviews yet.</p>
      ) : (
        <ul className="mx-auto grid max-w-5xl gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {data.reviews.map((r, i) => (
            <li key={i} className="flex flex-col gap-3 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5">
              <p className="text-lg leading-none" aria-label={`${r.rating} out of 5 stars`}>
                <span className="text-amber-500">{"★".repeat(r.rating)}</span>
                <span className="text-neutral-300">{"★".repeat(5 - r.rating)}</span>
              </p>
              {r.text ? <blockquote className="flex-1 text-sm whitespace-pre-line text-neutral-700">“{r.text}”</blockquote> : <div className="flex-1" />}
              <p className="text-sm">
                <span className="font-semibold">{r.name}</span>
                <span className="text-neutral-500"> · {monthName(r.date)}</span>
              </p>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
