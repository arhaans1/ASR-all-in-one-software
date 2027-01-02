import {
  listReviewRequests,
  canManage,
  contactDisplayName,
  contactLifecycle,
  contactTouchDates,
  fieldSections,
  formatCustomValue,
  listCustomFieldGroups,
  getContact,
  getNotetakerSetup,
  listAppointments,
  listHostCandidates,
  teamBookingCalendars,
  listAuditLog,
  listContactOpportunities,
  listCustomFields,
  listMeetings,
  listNotes,
  contactActivity,
  contactActivityCounts,
  visibleModules,
  listAccountPeople,
  listMetaEventLog,
  keptContact,
  listContactEmails,
  listContactTasks,
  contactObjectRecords,
  objectRecordChoices,
  contactBilling,
  billingDetailsLink,
  contactAutomations,
  listContactFiles,
  contactDocuments,
  canRemoveMembers,
  contactCourses,
  contactCommunities,
  listCourses,
  listCommunities,
  listOrders,
  listSubscriptions,
  listPaymentFailures,
  listPipelinesWithStages,
  listWhatsAppQrNumbers,
  oneByOne,
  CALL_DIRECTIONS,
  CALL_OUTCOMES,
} from "@asr/core";
import { MeetingsPanel } from "@/components/meetings/meetings-panel";
import { TRACKING_KEYS, touchLine, touchSummary } from "@asr/core/tracking-fields";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { ActivityFeed } from "@/components/activity-feed";
import { IntentLink as Link } from "@/components/intent-link";
import { OwnerPicker } from "@/components/permissions/owner-picker";
import { MetaEventLogList } from "@/components/tracking/meta-event-log";
import { formatDate } from "@/components/ui";
import { audienceOrigin } from "@/lib/audience-origin";
import { qrUsable, sendableChannels } from "@/lib/sendable-channels";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { openConversationAction, turnOffWhatsAppGroupAction } from "../../conversations/actions";
import { createOpportunityAction } from "../../opportunities/actions";
import { deleteContactAction, updateContactCustomFieldsAction } from "../actions";
import { AboutColumn, AboutFieldSections, AboutRow, AboutSection, DndSwitches, InlineField, LeadScoreField, ViewTrackingLink } from "./about-column";
import { AccessCard, PaymentsCard } from "./access-cards";
import { AiSummaryCard } from "./ai-summary-card";
import { AutomationsCard } from "./automations-card";
import { BillingCard } from "./billing-card";
import { contactHeaderLocation } from "./header-location";
import { Composer } from "./composer";
import { DocumentsCard } from "./documents-card";
import { FilesCard } from "./files-card";
import { AppointmentsCard, DealsCard, RecordsCard, TasksCard } from "./linked-cards";
import { GlanceSkeleton, GlanceStrip, RecordHeader, StatusChip, WhatsAppGroupChip, type GlanceData } from "./record-header";
import { MoreMenu, QuickActions, TagEditor, UnblockButton } from "./record-header-actions";
import { contactWhatsAppChannel, sendBlocker, type SendBlockers, type WhatsAppGroupTarget } from "./send-blockers";
import { RecordNav } from "./record-nav";
import type { RecordTab } from "./record-events";
import { CopyButton, MobileActionBar, RecordZones } from "./record-shell";
import { OtherEmails } from "./other-emails";
import { ReviewsCard } from "./reviews-card";
import { Timeline } from "./timeline";
import { parseTimelineFilter, TIMELINE_PAGE, timelineCounts, timelineKinds } from "./timeline-filters";

const TABS: RecordTab[] = ["activity", "details", "overview", "recordings"];

/** The browser tab shows whose record it is (several contacts are often open side by side). */
export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string; contactId: string }> }) {
  const { subAccountId, contactId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(contactId)) return {};
  const c = await asUser((tx) => getContact(tx, subAccountId, contactId)).catch(() => null);
  return { title: c ? contactDisplayName(c) : "Contact" };
}

type Has = { deals: boolean; calendars: boolean; reviews: boolean; payments: boolean; courses: boolean; community: boolean; conversations: boolean; automations: boolean };

/**
 * The contact record (docs/CONTACTS.md "Contact page"): a header with who they are and what to do next, then About
 * (left), the composer and timeline (centre) and everything linked to them (right). The header, About and the timeline
 * come from the first loads; the glance strip and the linked cards stream in after, so nothing waits on them.
 */
export default async function ContactPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string; contactId: string }>;
  searchParams: Promise<{ activity?: string; tab?: string }>;
}) {
  const { subAccountId, contactId } = await params;
  const { activity: activityParam, tab: tabParam } = await searchParams;
  // "Changes" has no item kinds of its own, so the first page doesn't depend on who looks; who may see it is checked below.
  const asked = parseTimelineFilter(activityParam, true);
  const validId = /^[0-9a-f-]{36}$/i.test(contactId);
  // The contact's own records don't depend on the role: start them while the access check runs.
  const core = startLoading(
    !validId
      ? Promise.resolve(null)
      : asUser(async (tx) => {
          const contact = await getContact(tx, subAccountId, contactId);
          if (!contact) return null;
          const [notes, tasks, fields, groups, billing, lifecycle, counts, items, lastTouch, touchDates, qrNumbers, otherEmails] = await oneByOne(
            () => listNotes(tx, subAccountId, contactId),
            () => listContactTasks(tx, subAccountId, contactId),
            () => listCustomFields(tx, subAccountId),
            () => listCustomFieldGroups(tx, subAccountId),
            () => contactBilling(tx, subAccountId, contactId),
            () => contactLifecycle(tx, contactId),
            () => contactActivityCounts(tx, subAccountId, contactId),
            () => contactActivity(tx, subAccountId, contactId, { kinds: timelineKinds(asked), limit: TIMELINE_PAGE + 1 }),
            () => contactActivity(tx, subAccountId, contactId, { kinds: ["message", "call"], limit: 1 }),
            () => contactTouchDates(tx, subAccountId, contactId),
            // A WhatsApp group that's on: the linked number it's sent from.
            () => (contact.waGroupChannelId ? listWhatsAppQrNumbers(tx, subAccountId) : Promise.resolve([])),
            () => listContactEmails(tx, subAccountId, contactId),
          );
          return { contact, otherEmails, notes, tasks, fields, groups, billing, lifecycle, counts, items, lastTouch, touchDates, qrNumbers };
        }),
  );
  const ctx = await requireModule(subAccountId, "contacts");
  if (!validId) notFound();
  const visible = new Set(visibleModules(ctx.level, ctx.modules).map((m) => m.key));
  const can = (perm: string) => ctx.level === "platform_admin" || ctx.permissions.includes(perm);
  const isAdmin = canManage(ctx.level);
  const has: Has = {
    deals: visible.has("opportunities"),
    calendars: visible.has("calendars"),
    reviews: visible.has("reputation"),
    payments: visible.has("payments"),
    courses: visible.has("courses"),
    community: visible.has("community"),
    conversations: visible.has("conversations"),
    automations: visible.has("automations"),
  };
  const canEdit = can("contacts.edit");
  const canBook = has.calendars && can("calendars.book");
  const canSend = has.conversations && can("conversations.send");
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";

  // The linked cards, in a transaction the page doesn't wait for (RLS applies). The glance strip reads the same load.
  const cards = startLoading(
    asUser((tx) =>
      oneByOne(
        () => (has.deals ? listContactOpportunities(tx, subAccountId, contactId) : Promise.resolve([])),
        () =>
          has.calendars
            ? listAppointments(tx, subAccountId, { contactId, from: new Date(Date.now() - 365 * 86_400_000), to: new Date(Date.now() + 365 * 86_400_000) })
            : Promise.resolve([]),
        () => (has.reviews ? listReviewRequests(tx, subAccountId, { contactId, limit: 5 }) : Promise.resolve([])),
        () => (has.payments ? contactDocuments(tx, subAccountId, contactId) : Promise.resolve(null)),
        () => (canBook ? teamBookingCalendars(tx, subAccountId) : Promise.resolve([])),
        () => (canBook ? listHostCandidates(tx, subAccountId) : Promise.resolve([])),
        () => (has.payments ? listOrders(tx, subAccountId, { contactId, limit: 10 }) : Promise.resolve([])),
        () => (has.payments ? listSubscriptions(tx, subAccountId, { contactId, limit: 10 }) : Promise.resolve([])),
        () => (has.payments ? listPaymentFailures(tx, subAccountId, { contactId, limit: 20 }) : Promise.resolve([])),
        () => (has.courses ? contactCourses(tx, subAccountId, contactId) : Promise.resolve([])),
        () => (has.community ? contactCommunities(tx, subAccountId, contactId) : Promise.resolve([])),
        () => (has.courses ? listCourses(tx, subAccountId) : Promise.resolve([])),
        () => (has.community ? listCommunities(tx, subAccountId) : Promise.resolve([])),
        () => (has.courses && has.community ? canRemoveMembers(tx, subAccountId) : Promise.resolve(false)),
        () => contactObjectRecords(tx, subAccountId, contactId),
        () => (canEdit ? objectRecordChoices(tx, subAccountId, contactId) : Promise.resolve([])),
        () => (has.deals && can("opportunities.create") ? listPipelinesWithStages(tx, subAccountId) : Promise.resolve([])),
        () => (has.automations ? contactAutomations(tx, subAccountId, contactId) : Promise.resolve(null)),
        () => listContactFiles(tx, subAccountId, contactId),
      ),
    ),
  );

  // What the header and the timeline need besides the contact: the team, what can be sent, and the change log (managers).
  const [base, extra] = await Promise.all([
    core(),
    asUser((tx) =>
      oneByOne(
        () => listAccountPeople(tx, ctx.agency.id, subAccountId),
        () => (canSend ? sendableChannels(tx, subAccountId) : Promise.resolve([] as string[])),
        // RLS returns history only to managers (agency staff, client admins); others get [].
        () => (isAdmin ? listAuditLog(tx, { agencyId: ctx.agency.id, contactId }, { limit: 20 }) : Promise.resolve([])),
        // Meta events sent about this contact (managers only, like the change log).
        () => (isAdmin ? listMetaEventLog(tx, subAccountId, { contactId, limit: 10 }) : Promise.resolve([])),
      ),
    ),
  ]);
  if (!base) {
    // Merged into another contact: old links open that one.
    const kept = await asUser((tx) => keptContact(tx, subAccountId, contactId));
    if (kept) redirect(`/s/${subAccountId}/contacts/${kept}`);
    notFound();
  }
  const { contact: c, notes, tasks, fields, groups, billing, lifecycle, counts, items, lastTouch, touchDates, qrNumbers } = base;
  const [people, channels, history, metaEvents] = extra;
  const filter = parseTimelineFilter(activityParam, isAdmin);
  const name = contactDisplayName(c);
  const personOpts = people.map((p) => ({ value: p.userId, label: p.name }));
  const taskItems = tasks.map((t) => ({ ...t, dueAt: t.dueAt?.toISOString() ?? null, completedAt: t.completedAt?.toISOString() ?? null }));
  const values = (c.customFields ?? {}) as Record<string, unknown>;
  const display = Object.fromEntries(fields.map((f) => [f.key, formatCustomValue(f, values[f.key])]));
  const isTeamMember = Boolean(c.teamUserId);
  const messageAction = has.conversations ? openConversationAction.bind(null, subAccountId, contactId) : null;
  // A teammate's own portal contact can be messaged, but not blocked (docs/CONVERSATIONS.md).
  const canMessage = canSend;
  const canBlock = canSend && !isTeamMember;
  // A WhatsApp group has no phone: it's sent to only from the linked (QR) number in it (docs/CONVERSATIONS.md "WhatsApp groups").
  const groupNumber = qrNumbers.find((n) => n.id === c.waGroupChannelId);
  const whatsappGroup: WhatsAppGroupTarget | null = c.waGroupJid
    ? {
        waGroupJid: c.waGroupJid,
        waGroupChannelId: c.waGroupChannelId,
        number: groupNumber?.phone ?? null,
        linked: groupNumber ? qrUsable({ address: groupNumber.phone ?? "", settings: { status: groupNumber.status } }) : false,
      }
    : null;
  const whatsapp = contactWhatsAppChannel(channels, Boolean(whatsappGroup));
  // First and latest touch in plain words (Lead & source, Tracking details); the first visit falls back to when they were added.
  const firstTouch = touchSummary(values, "first");
  const latestTouch = touchSummary(values, "latest");
  const hasTracking = TRACKING_KEYS.some((k) => typeof values[k] === "string" && values[k] !== "");
  const touchDateText = {
    first: firstTouch ? formatDate(touchDates.first ?? c.createdAt) : null,
    latest: latestTouch && touchDates.latest ? formatDate(touchDates.latest) : null,
  };
  const sendBlockers: SendBlockers = {
    email: sendBlocker("email", { can: canMessage, channel: channels.includes("email"), to: c.email, dnd: c.dndChannels, blocked: Boolean(c.messagesBlockedAt) }),
    whatsapp: sendBlocker("whatsapp", { can: canMessage, channel: Boolean(whatsapp), to: c.phone, dnd: c.dndChannels, blocked: Boolean(c.messagesBlockedAt), group: whatsappGroup }),
  };
  const pinned = notes
    .filter((n) => n.pinnedAt)
    .map((n) => ({ id: n.id, body: n.body, author: n.authorName ?? n.authorEmail ?? "Someone", at: n.createdAt }));
  const lastContacted = lastTouch[0] ? zoneTime(lastTouch[0].at, tz, { day: "numeric", month: "short", year: "numeric" }) : null;
  const initialTab = TABS.includes(tabParam as RecordTab) ? (tabParam as RecordTab) : null;
  const billingLink = billing ? billingDetailsLink(await audienceOrigin(subAccountId), contactId) : "";

  const company = c.companyName ? (
    c.companyId ? (
      <Link href={`/s/${subAccountId}/contacts/companies/${c.companyId}`} className="hover:text-ink hover:underline">
        {c.companyName}
      </Link>
    ) : (
      c.companyName
    )
  ) : null;
  const customText = (keys: string[]) => {
    for (const k of keys) {
      const v = values[k];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return null;
  };
  // Only places the contact gave us (a city / town field, typed, imported or from a form). Never the account's time
  // zone, an IP or browser guess, or anything about the person viewing the page.
  const sublineParts = [customText(["job_title", "title", "designation"]), company, contactHeaderLocation(values, fields)].filter(Boolean);

  const status = (
    <>
      {c.messagesBlockedAt ? <StatusChip tone="danger">Messages blocked</StatusChip> : null}
      {c.unsubscribedAt ? <StatusChip tone="warning">Unsubscribed</StatusChip> : null}
      {c.dndChannels.map((ch) => (
        <StatusChip key={ch} tone="warning">
          DND: {ch === "email" ? "Email" : "WhatsApp"}
        </StatusChip>
      ))}
      {c.portalBlockedAt ? <StatusChip tone="danger">Portal blocked</StatusChip> : null}
      {c.waGroupJid ? (
        <WhatsAppGroupChip on={Boolean(c.waGroupChannelId)} turnOff={canEdit && c.waGroupChannelId ? turnOffWhatsAppGroupAction.bind(null, subAccountId, contactId) : null} />
      ) : null}
    </>
  );

  const about = (
    <AboutColumn userId={ctx.userId}>
      <AboutSection id="info" userId={ctx.userId} title="Contact info">
        <InlineField subAccountId={subAccountId} contactId={contactId} field="firstName" label="First name" value={c.firstName ?? ""} disabled={!canEdit} />
        <InlineField subAccountId={subAccountId} contactId={contactId} field="lastName" label="Last name" value={c.lastName ?? ""} disabled={!canEdit} />
        <InlineField
          subAccountId={subAccountId}
          contactId={contactId}
          field="email"
          label="Email"
          type="email"
          value={c.email ?? ""}
          disabled={!canEdit}
          canMerge={canEdit && can("contacts.delete")}
          after={c.email ? <CopyButton text={c.email} label="Copy email" /> : null}
        />
        <OtherEmails subAccountId={subAccountId} contactId={contactId} emails={base.otherEmails} canEdit={canEdit} hasEmail={Boolean(c.email)} />
        <InlineField
          subAccountId={subAccountId}
          contactId={contactId}
          field="phone"
          label="Phone"
          type="tel"
          value={c.phone ?? ""}
          disabled={!canEdit}
          canMerge={canEdit && can("contacts.delete")}
          after={c.phone ? <CopyButton text={c.phone} label="Copy phone" /> : null}
        />
        <InlineField subAccountId={subAccountId} contactId={contactId} field="companyName" label="Company" value={c.companyName ?? ""} disabled={!canEdit} />
      </AboutSection>
      <AboutSection id="lead" userId={ctx.userId} title="Lead & source">
        <LeadScoreField subAccountId={subAccountId} contactId={contactId} score={c.leadScore} disabled={!canEdit} />
        <InlineField subAccountId={subAccountId} contactId={contactId} field="source" label="Source" value={c.source ?? ""} disabled={!canEdit} />
        <AboutRow label="Added" value={formatDate(c.createdAt)} text={formatDate(c.createdAt)} />
        <AboutRow label="Last contacted" value={lastContacted ?? "Never"} text={lastContacted} />
        {firstTouch ? <AboutRow label="First touch" value={touchLine(firstTouch)} /> : null}
        {latestTouch ? <AboutRow label="Latest touch" value={touchLine(latestTouch)} /> : null}
        {firstTouch || latestTouch || hasTracking ? <ViewTrackingLink /> : null}
      </AboutSection>
      <AboutSection id="messaging" userId={ctx.userId} title="Messaging preferences">
        <DndSwitches subAccountId={subAccountId} contactId={contactId} channels={c.dndChannels} disabled={!canEdit} />
        {c.messagesBlockedAt ? (
          <AboutRow label="Messages" text="Blocked">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-danger">Blocked</span>
              {canBlock ? <UnblockButton subAccountId={subAccountId} contactId={contactId} name={name} /> : null}
            </span>
          </AboutRow>
        ) : null}
        {c.waGroupJid ? (
          <AboutRow
            label="WhatsApp group"
            text="WhatsApp group"
            value={c.waGroupChannelId ? "On" : "Off · turn it on again under Conversations → Channels → Groups."}
          />
        ) : null}
        <p className="pt-1 pb-2 text-xs leading-relaxed text-muted">Nothing is sent on a Do not disturb channel. A STOP reply turns it on by itself; START turns it off.</p>
      </AboutSection>
      <AboutFieldSections
        sections={fieldSections(fields, groups)}
        values={values}
        display={display}
        userId={ctx.userId}
        subAccountId={subAccountId}
        action={updateContactCustomFieldsAction.bind(null, subAccountId, contactId)}
        firstFilledOpen
        touchDates={touchDateText}
      />
      {billing ? (
        <AboutSection id="billing" userId={ctx.userId} title="Billing details" defaultOpen={false}>
          <BillingCard subAccountId={subAccountId} billing={billing} link={billingLink} canSend={canEdit} bare />
        </AboutSection>
      ) : null}
    </AboutColumn>
  );

  const activity = (
    <>
      <AiSummaryCard subAccountId={subAccountId} contactId={contactId} tz={tz} />
      <Composer
        subAccountId={subAccountId}
        contactId={contactId}
        tz={tz}
        phone={c.phone}
        email={c.email}
        people={personOpts}
        userId={ctx.userId}
        whatsapp={whatsapp}
        whatsappGroup={whatsappGroup}
        canEmail={channels.includes("email")}
        canMessage={canMessage}
        canBook={canBook}
        callOptions={{ directions: Object.entries(CALL_DIRECTIONS), outcomes: Object.entries(CALL_OUTCOMES) }}
      />
      <Timeline
        subAccountId={subAccountId}
        contactId={contactId}
        contactName={c.firstName?.trim() || name}
        tz={tz}
        userId={ctx.userId}
        isAdmin={isAdmin}
        initialFilter={filter}
        initialItems={items.slice(0, TIMELINE_PAGE)}
        initialMore={items.length > TIMELINE_PAGE}
        counts={timelineCounts(counts)}
        pinned={pinned}
        changes={
          isAdmin ? (
            <>
              <ActivityFeed entries={history} compact timeZone={tz} />
              {metaEvents.length ? (
                <div className="mt-5 border-t border-line pt-4">
                  <p className="mb-1 text-xs font-medium tracking-wide text-muted uppercase">Meta events</p>
                  <MetaEventLogList entries={metaEvents} subAccountId={subAccountId} showContact={false} timeZone={tz} />
                </div>
              ) : null}
            </>
          ) : null
        }
      />
    </>
  );

  const linked = (
    <Suspense fallback={<LinkedSkeleton />}>
      <LinkedColumn
        load={cards}
        subAccountId={subAccountId}
        contactId={contactId}
        userId={ctx.userId}
        name={name}
        tz={tz}
        has={has}
        canEdit={canEdit}
        canBook={canBook}
        canManagePayments={can("payments.manage")}
        canSendReview={can("reputation.send")}
        canAddAutomation={can("automations.edit")}
        canStopAutomation={isAdmin}
        contact={{ email: c.email, phone: c.phone, companyId: c.companyId, companyName: c.companyName, portalBlockedAt: c.portalBlockedAt }}
        tasks={taskItems}
        people={personOpts}
      />
    </Suspense>
  );

  const recordings = (
    <Suspense fallback={<LinkedSkeleton />}>
      <ContactRecordings agencyId={ctx.agency.id} subAccountId={subAccountId} contactId={contactId} tz={tz} canEdit={canEdit} />
    </Suspense>
  );

  return (
    <div data-wide className="mx-auto w-full max-w-[1600px] pb-28 lg:pb-0">
      <RecordNav subAccountId={subAccountId} contactId={contactId} name={name} messageTab={whatsappGroup || (whatsapp && c.phone) ? "whatsapp" : "email"} />
      <RecordHeader
        name={name}
        subline={
          sublineParts.length ? (
            <>
              {sublineParts.map((p, i) => (
                <span key={i}>
                  {i ? " · " : null}
                  {p}
                </span>
              ))}
            </>
          ) : null
        }
        lifecycle={lifecycle}
        leadScore={c.leadScore}
        email={c.email}
        phone={c.phone}
        lastContacted={lastContacted}
        sourceLine={`${c.source ? `${c.source} · ` : ""}added ${formatDate(c.createdAt)}`}
        tags={<TagEditor subAccountId={subAccountId} contactId={contactId} tags={c.tags} canEdit={canEdit} />}
        status={status}
        owner={<OwnerPicker subAccountId={subAccountId} contactId={contactId} ownerUserId={c.ownerUserId ?? null} people={people} disabled={!canEdit} inline />}
        actions={
          <QuickActions
            messageAction={messageAction}
            can={{ book: canBook }}
            send={sendBlockers}
            more={
              <MoreMenu
                subAccountId={subAccountId}
                contactId={contactId}
                name={name}
                blocked={Boolean(c.messagesBlockedAt)}
                canBlock={canBlock}
                canMerge={can("contacts.edit") && can("contacts.delete")}
                canExport={can("contacts.export")}
                deleteAction={isAdmin ? deleteContactAction.bind(null, subAccountId, contactId) : null}
              />
            }
          />
        }
        glance={
          <Suspense fallback={<GlanceSkeleton />}>
            <Glance load={cards} has={has} tasks={taskItems} tz={tz} />
          </Suspense>
        }
      />
      <RecordZones about={about} activity={activity} linked={linked} recordings={recordings} initialTab={initialTab} />
      <MobileActionBar
        messageAction={messageAction}
        phone={c.phone}
        send={sendBlockers}
        can={{ book: canBook, block: canBlock, blocked: Boolean(c.messagesBlockedAt), remove: isAdmin }}
      />
    </div>
  );
}

type CardsLoad = () => Promise<
  [
    Awaited<ReturnType<typeof listContactOpportunities>>,
    Awaited<ReturnType<typeof listAppointments>>,
    Awaited<ReturnType<typeof listReviewRequests>>,
    Awaited<ReturnType<typeof contactDocuments>> | null,
    Awaited<ReturnType<typeof teamBookingCalendars>>,
    Awaited<ReturnType<typeof listHostCandidates>>,
    Awaited<ReturnType<typeof listOrders>>,
    Awaited<ReturnType<typeof listSubscriptions>>,
    Awaited<ReturnType<typeof listPaymentFailures>>,
    Awaited<ReturnType<typeof contactCourses>>,
    Awaited<ReturnType<typeof contactCommunities>>,
    Awaited<ReturnType<typeof listCourses>>,
    Awaited<ReturnType<typeof listCommunities>>,
    boolean,
    Awaited<ReturnType<typeof contactObjectRecords>>,
    Awaited<ReturnType<typeof objectRecordChoices>>,
    Awaited<ReturnType<typeof listPipelinesWithStages>>,
    Awaited<ReturnType<typeof contactAutomations>> | null,
    Awaited<ReturnType<typeof listContactFiles>>,
  ]
>;
type TaskItem = { status: string; dueAt: string | null };

/** The glance strip under the header, worked out from the linked cards' data once it's in. */
async function Glance<T extends TaskItem>({ load, has, tasks, tz }: { load: CardsLoad; has: Has; tasks: T[]; tz: string }) {
  const [deals, appts, , , , , orders, subscriptions, failures, courses] = await load();
  const now = Date.now();
  const paid = orders.filter((o) => o.status === "paid" || o.status === "refunded");
  const currency = paid[0]?.currency ?? "INR";
  const open = deals.filter((d) => d.status === "open");
  const next = appts
    .filter((a) => a.status === "booked" && a.startsAt.getTime() >= now)
    .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())[0];
  const openTasks = tasks.filter((t) => t.status === "open");
  const learning = courses.filter((x) => x.status === "active" && x.lessons > 0);
  const data: GlanceData = {
    ltv: has.payments ? { amount: paid.filter((o) => o.currency === currency).reduce((sum, o) => sum + o.amount - o.refundedAmount, 0), currency } : null,
    openDeals: has.deals ? { count: open.length, value: open.reduce((sum, d) => sum + Number(d.value), 0), currency: open[0]?.currency ?? "INR" } : null,
    nextAppointment: has.calendars ? (next?.startsAt ?? null) : undefined,
    tasks: { open: openTasks.length, overdue: openTasks.filter((t) => t.dueAt && Date.parse(t.dueAt) < now).length },
    courseProgress: has.courses && learning.length ? Math.round((learning.reduce((sum, x) => sum + Math.min(x.completed, x.lessons) / x.lessons, 0) / learning.length) * 100) : null,
    payments: has.payments ? { failed: failures.filter((f) => !f.resolvedAt).length, active: subscriptions.filter((s) => s.status === "active").length } : null,
  };
  return <GlanceStrip data={data} tz={tz} />;
}

/** The Call Recordings tab: the contact's meetings the notetaker recorded (docs/NOTETAKER.md). */
async function ContactRecordings({ agencyId, subAccountId, contactId, tz, canEdit }: { agencyId: string; subAccountId: string; contactId: string; tz: string; canEdit: boolean }) {
  const { entries, setup } = await asUser(async (tx) => ({ entries: await listMeetings(tx, { subAccountId, contactId }), setup: await getNotetakerSetup(tx, subAccountId) }));
  return <MeetingsPanel key={contactId} agencyId={agencyId} subAccountId={subAccountId} contactId={contactId} timeZone={tz} initial={entries} setup={setup} canManage={canEdit} />;
}

/** The right-hand column: a card for each module that's on, in the order people look for them. */
async function LinkedColumn({
  load,
  subAccountId,
  contactId,
  userId,
  name,
  tz,
  has,
  canEdit,
  canBook,
  canManagePayments,
  canSendReview,
  canAddAutomation,
  canStopAutomation,
  contact,
  tasks,
  people,
}: {
  load: CardsLoad;
  subAccountId: string;
  contactId: string;
  userId: string;
  name: string;
  tz: string;
  has: Has;
  canEdit: boolean;
  canBook: boolean;
  canManagePayments: boolean;
  canSendReview: boolean;
  canAddAutomation: boolean;
  canStopAutomation: boolean;
  contact: { email: string | null; phone: string | null; companyId: string | null; companyName: string | null; portalBlockedAt: Date | null };
  tasks: Parameters<typeof TasksCard>[0]["tasks"];
  people: { value: string; label: string }[];
}) {
  const [deals, appts, reviews, documents, bookingCalendars, bookingHosts, orders, subscriptions, failures, courseAccess, communityAccess, courseChoices, communityChoices, canRemove, records, recordChoices, pipelines, automations, files] =
    await load();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return (
    <>
      {has.deals ? (
        <DealsCard
          subAccountId={subAccountId}
          contactId={contactId}
          userId={userId}
          name={name}
          deals={deals}
          create={pipelines.length ? { action: createOpportunityAction.bind(null, subAccountId), pipelines } : null}
        />
      ) : null}
      {has.calendars ? (
        <AppointmentsCard
          subAccountId={subAccountId}
          userId={userId}
          appts={appts}
          book={
            canBook && bookingCalendars.length
              ? { calendars: bookingCalendars, hosts: bookingHosts.map((h) => ({ userId: h.userId, name: h.name })), contactId, today, tz }
              : null
          }
        />
      ) : null}
      <TasksCard subAccountId={subAccountId} contactId={contactId} userId={userId} tasks={tasks} people={people} tz={tz} />
      {automations ? (
        <AutomationsCard
          subAccountId={subAccountId}
          contactId={contactId}
          userId={userId}
          runs={automations.runs}
          choices={automations.choices}
          canAdd={canAddAutomation}
          canStop={canStopAutomation}
          timeZone={tz}
        />
      ) : null}
      {has.courses || has.community ? (
        <AccessCard
          subAccountId={subAccountId}
          contactId={contactId}
          userId={userId}
          courses={courseAccess}
          communities={communityAccess}
          courseChoices={courseChoices}
          communityChoices={communityChoices}
          canCourses={has.courses}
          canCommunity={has.community}
          canRemove={canRemove}
          blockedAt={contact.portalBlockedAt}
          name={name}
          timeZone={tz}
        />
      ) : null}
      {has.payments ? (
        <PaymentsCard
          subAccountId={subAccountId}
          contactId={contactId}
          userId={userId}
          timeZone={tz}
          orders={orders}
          subscriptions={subscriptions}
          failures={failures}
          canManage={canManagePayments}
        />
      ) : null}
      {documents ? <DocumentsCard subAccountId={subAccountId} contactId={contactId} userId={userId} docs={documents} canCreate={canManagePayments} /> : null}
      <FilesCard subAccountId={subAccountId} contactId={contactId} userId={userId} files={files} canEdit={canEdit} timeZone={tz} />
      {has.reviews ? (
        <ReviewsCard
          subAccountId={subAccountId}
          contactId={contactId}
          userId={userId}
          reviews={reviews}
          canSend={canSendReview}
          hasEmail={Boolean(contact.email)}
          hasPhone={Boolean(contact.phone)}
          timeZone={tz}
        />
      ) : null}
      <RecordsCard
        subAccountId={subAccountId}
        contactId={contactId}
        userId={userId}
        company={{ id: contact.companyId, name: contact.companyName }}
        records={records}
        choices={recordChoices}
        canEdit={canEdit}
      />
    </>
  );
}

function LinkedSkeleton() {
  return (
    <div className="space-y-3" aria-hidden>
      {[132, 104, 148].map((h) => (
        <div key={h} className="animate-pulse rounded-xl border border-line bg-surface" style={{ height: h }} />
      ))}
    </div>
  );
}
