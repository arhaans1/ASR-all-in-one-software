import type { ReactNode } from "react";
import { formatMoney, SUBSCRIPTION_STATUSES, type ContactCommunity, type ContactCourse, type listCommunities, type listCourses, type listOrders, type listSubscriptions, type PaymentFailure } from "@asr/core";
import { ArrowRight, CreditCard, GraduationCap, Users } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { RemoveMemberButton, UnblockMemberButton } from "@/components/remove-member-button";
import { FormDialog } from "@/components/form-dialog";
import { Badge, buttonClass, SelectField } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { zoneTime } from "@/lib/zone-time";
import { addContactCommunityAction, enrollContactAction } from "./access-actions";
import { EnrollmentToggle, MemberToggle } from "./access-buttons";
import { RetryLinkButton } from "./linked-buttons";
import { LinkedCard } from "./record-shell";

const DAY: Intl.DateTimeFormatOptions = { dateStyle: "medium" };
const ORDER_TONE = { paid: "success", pending: "warning", failed: "danger", refunded: "neutral" } as const;
const SUB_TONE = { pending: "neutral", active: "success", past_due: "danger", cancelled: "neutral", completed: "success" } as const;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const SOURCE: Record<string, string> = { manual: "given by hand", payment: "from a purchase", automation: "from an automation", bundle: "from a bundle", webinar: "from a webinar" };
const source = (s: string) => SOURCE[s] ?? `from ${s}`;

/** What the contact bought: their orders and subscriptions (docs/CONTACTS.md "Payments and access"). */
export function PaymentsCard({
  subAccountId,
  contactId,
  userId,
  timeZone,
  orders,
  subscriptions,
  failures = [],
  canManage = false,
}: {
  subAccountId: string;
  contactId: string;
  userId: string;
  timeZone: string | null;
  /** "Send link" on a failed charge (manage payments). */
  canManage?: boolean;
  orders: Awaited<ReturnType<typeof listOrders>>;
  subscriptions: Awaited<ReturnType<typeof listSubscriptions>>;
  /** Failed recurring charges (docs/PAYMENTS.md "When a recurring payment fails"). */
  failures?: PaymentFailure[];
}) {
  const paid = orders.filter((o) => o.status === "paid" || o.status === "refunded");
  const byCurrency = new Map<string, number>();
  for (const o of paid) byCurrency.set(o.currency, (byCurrency.get(o.currency) ?? 0) + o.amount - o.refundedAmount);
  const total = [...byCurrency].map(([cur, amount]) => formatMoney(amount, cur).replace(/\.00$/, "")).join(" + ");
  const row = "flex items-start justify-between gap-3 px-4 py-2.5 text-sm";
  return (
    <LinkedCard id="payments" userId={userId} title="Payments" icon={<CreditCard />} meta={paid.length ? `${total} spent` : undefined}>
      {orders.length === 0 && subscriptions.length === 0 && failures.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted">No orders or subscriptions yet.</p>
      ) : (
        <ul className="divide-y divide-line" aria-label="Orders and subscriptions">
          {failures.map((f) => (
            <li key={f.id} className={cn(row, !f.resolvedAt && "bg-warning/8")} data-testid="payment-failure">
              <div className="min-w-0">
                <p className="truncate font-medium text-ink">Failed payment · {f.productName}</p>
                <p className="text-xs text-muted">
                  {zoneTime(f.failedAt, timeZone)}
                  {f.reason ? ` · ${f.reason}` : ""}
                  {f.emailedAt && !f.resolvedAt ? " · pay link emailed" : ""}
                </p>
                {canManage && !f.resolvedAt ? (
                  <div className="mt-1.5">
                    <RetryLinkButton subAccountId={subAccountId} contactId={contactId} failureId={f.id} product={f.productName} />
                  </div>
                ) : null}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span className="font-medium text-ink tabular-nums">{formatMoney(f.amount, f.currency)}</span>
                <Badge tone={f.resolvedAt ? "success" : "warning"}>{f.resolvedAt ? "Paid later" : "Unpaid"}</Badge>
              </div>
            </li>
          ))}
          {subscriptions.map((s) => (
            <li key={s.id} className={row}>
              <div className="min-w-0">
                <p className="truncate font-medium text-ink">{s.productName}</p>
                <p className="text-xs text-muted">
                  {s.billing === "instalments" ? "Instalments" : "Subscription"} · {s.paidCount}
                  {s.totalCount ? ` of ${s.totalCount}` : ""} paid
                  {s.currentPeriodEnd && s.status === "active" ? ` · ${s.cancelAtPeriodEnd ? "ends" : "next"} ${zoneTime(s.currentPeriodEnd, timeZone, DAY)}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span className="font-medium text-ink tabular-nums">{formatMoney(s.amount, s.currency)}</span>
                <span className="flex flex-wrap justify-end gap-1">
                  {s.status === "active" && s.paidCount === 0 && s.trialEndsAt ? (
                    <Badge tone="neutral">Free trial</Badge>
                  ) : (
                    <Badge tone={SUB_TONE[s.status as "active"] ?? "neutral"}>{SUBSCRIPTION_STATUSES[s.status as "active"] ?? s.status}</Badge>
                  )}
                  {s.accessPausedAt ? <Badge tone="warning">Access paused</Badge> : null}
                </span>
              </div>
            </li>
          ))}
          {orders.map((o) => (
            <li key={o.id} className={row}>
              <div className="min-w-0">
                <p className="truncate font-medium text-ink">{o.productName}</p>
                <p className="text-xs text-muted">
                  {zoneTime(o.createdAt, timeZone, DAY)}
                  {o.couponCode ? ` · coupon ${o.couponCode}` : ""}
                  {o.refundedAmount > 0 && o.status !== "refunded" ? ` · ${formatMoney(o.refundedAmount, o.currency)} refunded` : ""}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <span className="font-medium text-ink tabular-nums">{formatMoney(o.amount, o.currency)}</span>
                <Badge tone={ORDER_TONE[o.status as "paid"] ?? "neutral"}>{cap(o.status)}</Badge>
              </div>
            </li>
          ))}
        </ul>
      )}
      <CardLink href={`/s/${subAccountId}/payments`}>Open all payments</CardLink>
    </LinkedCard>
  );
}

/** "Open all payments →" at the foot of a linked card. */
export function CardLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="flex items-center gap-1 border-t border-line px-4 py-2.5 text-xs font-medium text-brand hover:underline">
      {children} <ArrowRight className="size-3.5" />
    </Link>
  );
}

/** The contact's course access and community memberships, with "give access" from here. */
export function AccessCard({
  subAccountId,
  contactId,
  userId,
  courses,
  communities,
  courseChoices,
  communityChoices,
  canCourses,
  canCommunity,
  canRemove = false,
  blockedAt = null,
  name = "this contact",
  timeZone,
}: {
  subAccountId: string;
  contactId: string;
  userId: string;
  /** "Remove member" and "Unblock" (docs/COURSES.md "Remove a member"): needs Edit courses and Moderate the community. */
  canRemove?: boolean;
  blockedAt?: Date | null;
  name?: string;
  timeZone?: string;
  courses: ContactCourse[];
  communities: ContactCommunity[];
  courseChoices: Awaited<ReturnType<typeof listCourses>>;
  communityChoices: Awaited<ReturnType<typeof listCommunities>>;
  canCourses: boolean;
  canCommunity: boolean;
}) {
  const haveCourse = new Set(courses.filter((c) => c.status === "active").map((c) => c.courseId));
  const haveCommunity = new Set(communities.filter((c) => c.status === "active").map((c) => c.communityId));
  const openCourses = courseChoices.filter((c) => !haveCourse.has(c.id));
  const openCommunities = communityChoices.filter((c) => !haveCommunity.has(c.id));
  const total = courses.length + communities.length;
  const giveButtons =
    (canCourses && openCourses.length) || (canCommunity && openCommunities.length) ? (
      <>
        {canCourses && openCourses.length ? (
          <FormDialog trigger="Give course" triggerVariant="secondary" triggerSize="sm" title="Give course access" action={enrollContactAction.bind(null, subAccountId, contactId)} submitLabel="Give access">
            <SelectField label="Course" name="courseId" required defaultValue="">
              <option value="" disabled>
                Pick a course
              </option>
              {openCourses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                  {c.status === "published" ? "" : " (draft)"}
                </option>
              ))}
            </SelectField>
            <p className="text-sm text-muted">They can sign in to the student portal with this contact's email.</p>
          </FormDialog>
        ) : null}
        {canCommunity && openCommunities.length ? (
          <FormDialog trigger="Add to community" triggerVariant="secondary" triggerSize="sm" title="Add to a community" action={addContactCommunityAction.bind(null, subAccountId, contactId)} submitLabel="Add">
            <SelectField label="Community" name="communityId" required defaultValue="">
              <option value="" disabled>
                Pick a community
              </option>
              {openCommunities.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </SelectField>
          </FormDialog>
        ) : null}
      </>
    ) : null;
  const active = haveCourse.size + haveCommunity.size;
  return (
    <LinkedCard id="access" userId={userId} title="Courses & communities" icon={<GraduationCap />} meta={total ? String(total) : undefined}>
      {blockedAt ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-danger/5 px-4 py-2.5 text-sm" data-testid="member-blocked">
          <p className="text-ink">
            <span className="font-medium">Blocked from courses and community</span> since {zoneTime(blockedAt, timeZone, { dateStyle: "medium" })}. No purchase, automation or join request gives them access.
          </p>
          {canRemove ? <UnblockMemberButton subAccountId={subAccountId} contactId={contactId} name={name} /> : null}
        </div>
      ) : null}
      {total === 0 ? (
        <p className="px-4 py-3 text-sm text-muted">No course or community access yet.</p>
      ) : (
        <ul className="divide-y divide-line" aria-label="Course and community access">
          {courses.map((c) => {
            const pct = c.lessons ? Math.round((Math.min(c.completed, c.lessons) / c.lessons) * 100) : 0;
            return (
              <li data-click-row="" key={c.enrollmentId} className="px-4 py-2.5 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-start gap-2">
                    <GraduationCap className="mt-0.5 size-4 shrink-0 text-muted" />
                    <div className="min-w-0">
                      <RowLink href={`/s/${subAccountId}/learning/courses/${c.courseId}`} className="block truncate font-medium text-ink hover:text-brand hover:underline">
                        {c.title}
                      </RowLink>
                      <p className="text-xs text-muted">
                        {c.lessons ? `${Math.min(c.completed, c.lessons)} of ${c.lessons} lessons done` : "No lessons yet"} · {source(c.source)}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge tone={c.status === "active" ? "success" : "neutral"}>{c.status === "active" ? "Active" : "Removed"}</Badge>
                    {canCourses ? <EnrollmentToggle subAccountId={subAccountId} contactId={contactId} enrollmentId={c.enrollmentId} title={c.title} active={c.status === "active"} /> : null}
                  </div>
                </div>
                {c.lessons && c.status === "active" ? (
                  <div className="mt-2 flex items-center gap-2 pl-6" aria-hidden>
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-muted">
                      <div className="h-full rounded-full bg-success" style={{ width: `${pct}%` }} />
                    </div>
                    <span className="w-9 text-right text-xs text-muted tabular-nums">{pct}%</span>
                  </div>
                ) : null}
              </li>
            );
          })}
          {communities.map((m) => (
            <li data-click-row="" key={m.memberId} className="flex items-start justify-between gap-2 px-4 py-2.5 text-sm">
              <div className="flex min-w-0 items-start gap-2">
                <Users className="mt-0.5 size-4 shrink-0 text-muted" />
                <div className="min-w-0">
                  <RowLink href={`/s/${subAccountId}/learning/community/${m.communityId}`} className="block truncate font-medium text-ink hover:text-brand hover:underline">
                    {m.name}
                  </RowLink>
                  <p className="text-xs text-muted">Community · {m.source === "manual" ? "added by hand" : source(m.source)}</p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Badge tone={m.status === "active" ? "success" : "neutral"}>{m.status === "active" ? "Member" : "Removed"}</Badge>
                {canCommunity ? <MemberToggle subAccountId={subAccountId} contactId={contactId} memberId={m.memberId} name={m.name} active={m.status === "active"} /> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {active || giveButtons ? (
        <div className="flex flex-wrap gap-2 border-t border-line px-4 py-2.5">
          {active ? (
            <Link href={`/s/${subAccountId}/learning/members/${contactId}`} className={buttonClass("secondary", "sm")} data-testid="contact-learning">
              Learning
            </Link>
          ) : null}
          {canRemove && !blockedAt && active ? <RemoveMemberButton subAccountId={subAccountId} contactId={contactId} name={name} size="sm" /> : null}
          {giveButtons}
        </div>
      ) : null}
    </LinkedCard>
  );
}
