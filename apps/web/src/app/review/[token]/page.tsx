import { guestOpenReview } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { guestPassword } from "@/app/studio-actions";
import { GuestReview, GuestUnlock } from "./guest-review";

export const dynamic = "force-dynamic";
export const metadata = { title: "Review", robots: { index: false } };

const MESSAGE = {
  not_found: "This review link doesn't exist. Ask for a new one.",
  revoked: "This review link was turned off. Ask for a new one.",
  expired: "This review link has expired (links last 14 days). Ask for a new one.",
} as const;

/** A guest reviewer (no login): view the item, comment, approve or ask for changes. Nothing else. */
export default async function ReviewPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const password = await guestPassword(token);
  const res = /^[0-9a-f]{64}$/.test(token) ? await withAnon(getDatabase(), (tx) => guestOpenReview(tx, token, password)) : ({ ok: false, error: "not_found" } as const);
  return (
    <main data-light-page="" className="min-h-screen bg-[#f6f6f8] px-4 py-10 text-[#0b0b10]">
      <div className="mx-auto max-w-5xl">
        {res.ok ? (
          <GuestReview token={token} review={res.value} />
        ) : res.error === "password_required" || res.error === "wrong_password" ? (
          <GuestUnlock token={token} wrong={res.error === "wrong_password"} />
        ) : (
          <div className="mx-auto max-w-md rounded-2xl bg-white p-8 text-center shadow-sm ring-1 ring-black/5">
            <h1 className="text-xl font-semibold">Review link unavailable</h1>
            <p className="mt-2 text-sm text-neutral-600">{MESSAGE[res.error]}</p>
          </div>
        )}
      </div>
    </main>
  );
}
