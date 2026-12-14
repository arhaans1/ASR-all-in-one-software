import type { ReviewRequestRow } from "@asr/core";
import { Star } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Select } from "@/components/ui";
import { LinkedCard } from "./record-shell";
import { sendReviewRequestAction } from "../../reputation/actions";
import { zoneTime } from "@/lib/zone-time";

const DATE: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };

/** A contact's review requests, and "Ask for a review" (Reputation module). */
export function ReviewsCard({ subAccountId, contactId, userId, reviews, canSend, hasEmail, hasPhone, timeZone }: { subAccountId: string; contactId: string; userId: string; reviews: ReviewRequestRow[]; canSend: boolean; hasEmail: boolean; hasPhone: boolean; timeZone: string }) {
  const rated = reviews.find((r) => r.rating);
  return (
    <LinkedCard id="reviews" userId={userId} title="Reviews" icon={<Star />} meta={rated ? `${rated.rating}★` : reviews.length ? "Asked" : undefined} defaultOpen={reviews.length > 0}>
      <div className="space-y-3 px-4 py-3">
        <p className="text-xs text-muted">They rate you on a private page and are offered your review link.</p>
        {reviews.length ? (
          <ul className="space-y-2 text-sm">
            {reviews.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-muted">Asked {zoneTime(r.createdAt, timeZone, DATE)}</span>
                {r.rating ? (
                  <span className="inline-flex items-center gap-0.5 text-warning" aria-label={`${r.rating} out of 5 stars`}>
                    {[1, 2, 3, 4, 5].map((i) => <Star key={i} className={`size-3.5 ${i <= r.rating! ? "fill-current" : "text-line"}`} />)}
                  </span>
                ) : (
                  <span className="text-muted">{r.openedAt ? "Opened, not rated" : "Not opened yet"}</span>
                )}
                {r.reviewClickedAt ? <span className="text-xs text-muted">· went to your review page</span> : null}
                {r.feedback ? <p className="w-full rounded-md bg-surface-muted px-3 py-2 whitespace-pre-wrap">{r.feedback}</p> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">Not asked yet.</p>
        )}
        {canSend ? (
          <ActionForm action={sendReviewRequestAction.bind(null, subAccountId, contactId)} className="flex flex-wrap items-center gap-2">
            <Select name="channel" aria-label="Send by" className="w-auto" defaultValue={hasEmail ? "email" : "whatsapp_qr"}>
              <option value="email" disabled={!hasEmail}>Email</option>
              <option value="whatsapp_qr" disabled={!hasPhone}>WhatsApp (QR)</option>
              <option value="whatsapp" disabled={!hasPhone}>WhatsApp API (within 24 hours of their last message)</option>
            </Select>
            <SubmitButton size="sm">Ask for a review</SubmitButton>
            <Link href={`/s/${subAccountId}/reputation`} className="text-xs text-brand hover:underline">Settings</Link>
          </ActionForm>
        ) : null}
      </div>
    </LinkedCard>
  );
}
