import {
  listReviewRequests,
  canManage,
  contactDisplayName,
  contactLifecycle,
  fieldSections,
  formatCustomValue,
  listCustomFieldGroups,
  getContact,
  listAppointments,
  listHostCandidates,
  teamBookingCalendars,
  listAuditLog,
  listContactOpportunities,
  listCustomFields,
  listNotes,
  listCalls,
  contactActivity,
  ACTIVITY_KINDS,
  type ActivityKind,
  visibleModules,
  listAccountPeople,
  listMetaEventLog,
  listContactTasks,
  contactObjectRecords,
  objectRecordChoices,
  contactBilling,
  billingDetailsLink,
  contactDocuments,
  canRemoveMembers,
  contactCourses,
  contactCommunities,
  listCourses,
  listCommunities,
  listOrders,
  listSubscriptions,
  listPaymentFailures,
  oneByOne,
} from "@asr/core";
import { requestOrigin } from "@/lib/actions";
import { ContactBlockButton } from "../../conversations/thread-menu";
import { AddTaskButton, TaskList } from "@/components/contact-tasks";
import { ActivityFeed } from "@/components/activity-feed";
import { zoneTime } from "@/lib/zone-time";
import { MetaEventLogList } from "@/components/tracking/meta-event-log";
import { openConversationAction, turnOffWhatsAppGroupAction } from "../../conversations/actions";
import { AppointmentList } from "@/components/appointment-list";
import { BookAppointmentButton } from "../../calendars/book-appointment";
import { ArrowLeft, Pin, PinOff, Boxes, Building, KanbanSquare, Mail, MessageSquareText, Phone, Trash2, MessagesSquare, Users } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Avatar, Badge, Card, CardBody, CardHeader, Checkbox, formatDate, Input, formatMoney, Textarea } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { LifecyclePill } from "./lifecycle-pill";
import { OwnerPicker } from "@/components/permissions/owner-picker";
import { ContactFieldSections } from "@/components/contact-field-sections";
import { addNoteAction, deleteContactAction, setContactDndAction, setLeadScoreAction,
  updateContactAction, updateContactCustomFieldsAction } from "../actions";
import { ContactFields } from "../contact-fields";
import { BillingCard } from "./billing-card";
import { CallsCard } from "./calls-card";
import { ActivityCard } from "./activity-card";
import { pinNoteAction } from "./call-actions";
import { DocumentsCard } from "./documents-card";
import { ReviewsCard } from "./reviews-card";
import { AiSummaryCard } from "./ai-summary-card";
import { AccessCard, PaymentsCard } from "./access-cards";
import { FormDialog } from "@/components/form-dialog";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SelectField } from "@/components/ui";
import { linkRecordToContactAction } from "../objects/actions";
import { UnlinkButton } from "../objects/object-buttons";

const STATUS_TONE = { open: "brand", won: "success", lost: "danger", abandoned: "neutral" } as const;

/** The browser tab shows whose record it is (several contacts are often open side by side). */
export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string; contactId: string }> }) {
  const { subAccountId, contactId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(contactId)) return {};
  const c = await asUser((tx) => getContact(tx, subAccountId, contactId)).catch(() => null);
  return { title: c ? contactDisplayName(c) : "Contact" };
}

export default async function ContactPage({
  params,
  searchParams,
}: {
  params: Promise<{ subAccountId: string; contactId: string }>;
  searchParams: Promise<{ activity?: string }>;
}) {
  const { subAccountId, contactId } = await params;
  const { activity: activityParam } = await searchParams;
  const activityKind = activityParam && activityParam in ACTIVITY_KINDS ? (activityParam as ActivityKind) : null;
  const validId = /^[0-9a-f-]{36}$/i.test(contactId);
  // The contact's own records don't depend on the role: start them while the access check runs.
  const core = startLoading(
    !validId ? Promise.resolve(null) : asUser(async (tx) => {
      const contact = await getContact(tx, subAccountId, contactId);
      if (!contact) return null;
      const [notes, tasks, fields, groups, records, billing, calls, activity, lifecycle] = await oneByOne(
        () => listNotes(tx, subAccountId, contactId),
        () => listContactTasks(tx, subAccountId, contactId),
        () => listCustomFields(tx, subAccountId),
        () => listCustomFieldGroups(tx, subAccountId),
        () => contactObjectRecords(tx, subAccountId, contactId),
        () => contactBilling(tx, subAccountId, contactId),
        () => listCalls(tx, subAccountId, contactId),
        () => contactActivity(tx, subAccountId, contactId, { kinds: activityKind ? [activityKind] : undefined, limit: 50 }),
        () => contactLifecycle(tx, contactId),
      );
      return { contact, notes, tasks, fields, groups, records, billing, calls, activity, lifecycle };
    }),
  );
  const ctx = await requireModule(subAccountId, "contacts");
  if (!validId) notFound();
  const canSeeDeals = visibleModules(ctx.level, ctx.modules).some((m) => m.key === "opportunities");
  const canSeeAppointments = visibleModules(ctx.level, ctx.modules).some((m) => m.key === "calendars");
  const canSeeReviews = visibleModules(ctx.level, ctx.modules).some((m) => m.key === "reputation");
  const canSeePayments = visibleModules(ctx.level, ctx.modules).some((m) => m.key === "payments");
  const canSeeCourses = visibleModules(ctx.level, ctx.modules).some((m) => m.key === "courses");
  const canSeeCommunity = visibleModules(ctx.level, ctx.modules).some((m) => m.key === "community");
  const canBook = canSeeAppointments && (ctx.level === "platform_admin" || ctx.permissions.includes("calendars.book"));

  // The role-dependent cards, in two more transactions that run alongside (RLS applies to each).
  const [base, cards, admin] = await Promise.all([
    core(),
    asUser((tx) =>
      oneByOne(
        () => (canSeeDeals ? listContactOpportunities(tx, subAccountId, contactId) : Promise.resolve([])),
        () =>
          canSeeAppointments
            ? listAppointments(tx, subAccountId, { contactId, from: new Date(Date.now() - 365 * 86_400_000), to: new Date(Date.now() + 365 * 86_400_000) })
            : Promise.resolve([]),
        () => (canSeeReviews ? listReviewRequests(tx, subAccountId, { contactId, limit: 5 }) : Promise.resolve([])),
        () => (canSeePayments ? contactDocuments(tx, subAccountId, contactId) : Promise.resolve(null)),
        () => (canBook ? teamBookingCalendars(tx, subAccountId) : Promise.resolve([])),
        () => (canBook ? listHostCandidates(tx, subAccountId) : Promise.resolve([])),
        () => (canSeePayments ? listOrders(tx, subAccountId, { contactId, limit: 10 }) : Promise.resolve([])),
        () => (canSeePayments ? listSubscriptions(tx, subAccountId, { contactId, limit: 10 }) : Promise.resolve([])),
        () => (canSeePayments ? listPaymentFailures(tx, subAccountId, { contactId, limit: 20 }) : Promise.resolve([])),
        () => (canSeeCourses ? contactCourses(tx, subAccountId, contactId) : Promise.resolve([])),
        () => (canSeeCommunity ? contactCommunities(tx, subAccountId, contactId) : Promise.resolve([])),
        () => (canSeeCourses ? listCourses(tx, subAccountId) : Promise.resolve([])),
        () => (canSeeCommunity ? listCommunities(tx, subAccountId) : Promise.resolve([])),
        () => (canSeeCourses && canSeeCommunity ? canRemoveMembers(tx, subAccountId) : Promise.resolve(false)),
      ),
    ),
    asUser((tx) =>
      oneByOne(
        // RLS returns history only to managers (agency staff, client admins); others get [].
        () => (canManage(ctx.level) ? listAuditLog(tx, { agencyId: ctx.agency.id, contactId }, { limit: 20 }) : Promise.resolve([])),
        () => listAccountPeople(tx, ctx.agency.id, subAccountId),
        // Meta events sent about this contact (admins only, like History).
        () => (canManage(ctx.level) ? listMetaEventLog(tx, subAccountId, { contactId, limit: 10 }) : Promise.resolve([])),
        () => (ctx.level === "platform_admin" || ctx.permissions.includes("contacts.edit") ? objectRecordChoices(tx, subAccountId, contactId) : Promise.resolve([])),
      ),
    ),
  ]);
  if (!base) notFound();
  const { contact: c, notes, tasks, fields, groups, records, billing, calls, activity, lifecycle } = base;
  const [deals, appts, reviews, documents, bookingCalendars, bookingHosts, orders, subscriptions, paymentFailures, courseAccess, communityAccess, courseChoices, communityChoices, canRemove] = cards;
  const [history, people, metaEvents, recordChoices] = admin;
  const name = contactDisplayName(c);
  const recordGroups: [string, typeof recordChoices][] = [];
  for (const r of recordChoices) {
    const last = recordGroups.at(-1);
    if (last?.[0] === r.pluralName) last[1].push(r);
    else recordGroups.push([r.pluralName, [r]]);
  }
  const canEdit = ctx.level === "platform_admin" || ctx.permissions.includes("contacts.edit");
  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const personOpts = people.map((p) => ({ value: p.userId, label: p.name }));
  const taskItems = tasks.map((t) => ({ ...t, dueAt: t.dueAt?.toISOString() ?? null, completedAt: t.completedAt?.toISOString() ?? null }));
  const values = (c.customFields ?? {}) as Record<string, unknown>;
  const display = Object.fromEntries(fields.map((f) => [f.key, formatCustomValue(f, values[f.key])]));

  return (
    <>
      <Link href={`/s/${subAccountId}/contacts`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Contacts
      </Link>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          <Avatar name={name} size="lg" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight text-ink">{name}</h1>
              <LifecyclePill lifecycle={lifecycle} />
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              {c.email ? (
                <a href={`mailto:${c.email}`} className="inline-flex items-center gap-1.5 hover:text-ink">
                  <Mail className="size-3.5" /> {c.email}
                </a>
              ) : null}
              {c.phone ? (
                <a href={`tel:${c.phone.replace(/\s/g, "")}`} className="inline-flex items-center gap-1.5 hover:text-ink">
                  <Phone className="size-3.5" /> {c.phone}
                </a>
              ) : null}
              {c.companyName && c.companyId ? (
                <Link href={`/s/${subAccountId}/contacts/companies/${c.companyId}`} className="inline-flex items-center gap-1.5 hover:text-ink">
                  <Building className="size-3.5" /> {c.companyName}
                </Link>
              ) : c.companyName ? (
                <span className="inline-flex items-center gap-1.5">
                  <Building className="size-3.5" /> {c.companyName}
                </span>
              ) : null}
            </div>
            {c.waGroupJid ? (
              <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted">
                <span className="inline-flex items-center gap-1.5">
                  <Users className="size-3.5" /> WhatsApp group
                </span>
                {c.waGroupChannelId ? <Badge tone="success">On</Badge> : <Badge tone="neutral">Off</Badge>}
                {c.waGroupChannelId ? (
                  <ConfirmDialog
                    trigger="Turn off"
                    triggerClassName="h-7 px-2 text-xs"
                    title="Turn this group off?"
                    description="Nothing more is sent to the group or recorded from it, and its automations stop sending. The contact and its conversation stay. Turn it on again from the number's Groups."
                    action={turnOffWhatsAppGroupAction.bind(null, subAccountId, contactId)}
                    confirmLabel="Turn off"
                  />
                ) : (
                  <span className="text-xs">Turn it on again under Conversations → Channels → Groups.</span>
                )}
              </div>
            ) : null}
            {c.tags.length || c.dndChannels.length || c.messagesBlockedAt ? (
              <div className="mt-2 flex flex-wrap gap-1">
                {c.messagesBlockedAt ? <Badge tone="danger">Messages blocked</Badge> : null}
                {c.dndChannels.map((ch) => (
                  <Badge key={ch} tone="danger">
                    Do not disturb: {ch === "email" ? "email" : "WhatsApp"}
                  </Badge>
                ))}
                {c.tags.map((t) => (
                  <Badge key={t}>{t}</Badge>
                ))}
              </div>
            ) : null}
          </div>
        </div>
        <div className="flex items-center gap-2">
        {visibleModules(ctx.level, ctx.modules).some((m) => m.key === "conversations") ? (
          <form action={openConversationAction.bind(null, subAccountId, contactId)}>
            <button className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-action px-3 text-xs font-medium text-on-action hover:bg-action-hover">
              <MessagesSquare className="size-4" /> Message
            </button>
          </form>
        ) : null}
        {visibleModules(ctx.level, ctx.modules).some((m) => m.key === "conversations") && !c.teamUserId && (ctx.level === "platform_admin" || ctx.permissions.includes("conversations.send")) ? (
          <ContactBlockButton subAccountId={subAccountId} contactId={contactId} name={name} blocked={!!c.messagesBlockedAt} />
        ) : null}
        {canManage(ctx.level) ? (
          <ConfirmDialog
            trigger={
              <>
                <Trash2 className="size-4" /> Delete contact
              </>
            }
            triggerClassName="text-danger hover:bg-danger/10 hover:text-danger"
            title="Delete this contact?"
            description="This deletes the contact for good, with their deals, notes, tasks and conversations. It can't be undone."
            action={deleteContactAction.bind(null, subAccountId, contactId)}
            confirmLabel="Delete contact"
          />
        ) : null}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
        <div className="h-fit space-y-4">
          <Card>
            <CardHeader title="Contact details" description={`Added ${formatDate(c.createdAt)}${c.source ? ` · from ${c.source}` : ""}`} />
            <CardBody>
              <OwnerPicker subAccountId={subAccountId} contactId={contactId} ownerUserId={c.ownerUserId ?? null} people={people} disabled={!(ctx.level === "platform_admin" || ctx.permissions.includes("contacts.edit"))} />
              <ActionForm action={updateContactAction.bind(null, subAccountId, contactId)} className="space-y-4" successMessage="Contact saved.">
                <ContactFields values={c} />
                <div className="flex justify-end border-t border-line pt-4">
                  <SubmitButton>Save changes</SubmitButton>
                </div>
              </ActionForm>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Lead score" description="Points from scoring rules (Automations → Lead scoring), automations (“Change lead score”) or set by hand. Raising it can start “Lead score reached” automations." />
            <CardBody>
              <ActionForm action={setLeadScoreAction.bind(null, subAccountId, contactId)} className="flex items-end gap-2" successMessage="Lead score saved.">
                <div className="w-32">
                  <Input name="score" type="number" step={1} defaultValue={c.leadScore} disabled={!canEdit} aria-label="Lead score" />
                </div>
                {canEdit ? (
                  <SubmitButton size="sm" variant="secondary">
                    Set score
                  </SubmitButton>
                ) : null}
              </ActionForm>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Do not disturb" description="Nothing is sent on a channel that's ticked: your messages, automations and broadcasts. A STOP reply ticks it by itself; START unticks it." />
            <CardBody>
              <ActionForm action={setContactDndAction.bind(null, subAccountId, contactId)} className="space-y-3" successMessage="Saved.">
                <div className="flex flex-wrap gap-x-6 gap-y-2">
                  <Checkbox name="dnd" value="email" label="Email" defaultChecked={c.dndChannels.includes("email")} disabled={!canEdit} />
                  <Checkbox name="dnd" value="whatsapp" label="WhatsApp" defaultChecked={c.dndChannels.includes("whatsapp")} disabled={!canEdit} />
                </div>
                {canEdit ? (
                  <div className="flex justify-end">
                    <SubmitButton size="sm" variant="secondary">
                      Save
                    </SubmitButton>
                  </div>
                ) : null}
              </ActionForm>
            </CardBody>
          </Card>
          {billing ? <BillingCard subAccountId={subAccountId} billing={billing} link={billingDetailsLink(await requestOrigin(), contactId)} canSend={canEdit} /> : null}
          {documents ? (
            <DocumentsCard subAccountId={subAccountId} contactId={contactId} docs={documents} canCreate={ctx.level === "platform_admin" || ctx.permissions.includes("payments.manage")} />
          ) : null}
          <ContactFieldSections
            sections={fieldSections(fields, groups)}
            values={values}
            display={display}
            userId={ctx.userId}
            subAccountId={subAccountId}
            action={updateContactCustomFieldsAction.bind(null, subAccountId, contactId)}
          />
        </div>

        <div className="space-y-6">
          <AiSummaryCard subAccountId={subAccountId} contactId={contactId} />
          {canSeeDeals ? (
            <Card>
              <CardHeader title="Deals" description={deals.length ? `${deals.length} in pipelines` : undefined} />
              {deals.length === 0 ? (
                <CardBody className="flex items-center gap-3 text-sm text-muted">
                  <KanbanSquare className="size-4" /> No deals yet.
                  <Link href={`/s/${subAccountId}/opportunities`} className="font-medium text-brand hover:underline">
                    Open pipeline
                  </Link>
                </CardBody>
              ) : (
                <ul className="divide-y divide-line">
                  {deals.map((d) => (
                    <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                      <div className="min-w-0">
                        <p className="truncate font-medium text-ink">{d.title}</p>
                        <p className="text-xs text-muted">
                          {d.pipelineName} · {d.stageName}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-ink tabular-nums">{formatMoney(Number(d.value), d.currency)}</span>
                        <Badge tone={STATUS_TONE[d.status]} className="capitalize">
                          {d.status}
                        </Badge>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          ) : null}

          {records.length || recordChoices.length ? (
            <Card>
              <CardHeader
                title="Records"
                description={records.length ? undefined : "Custom object records linked to this contact."}
                actions={
                  canEdit && recordChoices.length ? (
                    <FormDialog trigger="Link" triggerVariant="secondary" title="Link a record" action={linkRecordToContactAction.bind(null, subAccountId, contactId)} submitLabel="Link" successMessage="Record linked.">
                      <SelectField label="Record" name="recordId" required defaultValue="">
                        <option value="" disabled>Pick a record</option>
                        {recordGroups.map(([group, list]) => (
                          <optgroup key={group} label={group}>
                            {list.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.name}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </SelectField>
                    </FormDialog>
                  ) : null
                }
              />
              {records.length ? (
                <ul className="divide-y divide-line">
                  {records.map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-2 px-5 py-2.5 text-sm">
                      <div className="flex min-w-0 items-center gap-2">
                        <Boxes className="size-4 shrink-0 text-muted" />
                        <Link href={`/s/${subAccountId}/contacts/objects/${r.objectId}/${r.id}`} className="truncate font-medium text-ink hover:text-brand hover:underline">
                          {r.name}
                        </Link>
                        <span className="shrink-0 text-xs text-muted">{r.objectName}</span>
                      </div>
                      {canEdit ? <UnlinkButton subAccountId={subAccountId} recordId={r.id} contactId={contactId} label={`Unlink ${r.name}`} /> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </Card>
          ) : null}

          {appts.length || bookingCalendars.length ? (
            <Card>
              <CardHeader
                title="Appointments"
                actions={
                  bookingCalendars.length ? (
                    <BookAppointmentButton
                      subAccountId={subAccountId}
                      calendars={bookingCalendars}
                      hosts={bookingHosts.map((h) => ({ userId: h.userId, name: h.name }))}
                      contactId={contactId}
                      today={new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())}
                      tz={tz}
                      triggerVariant="secondary"
                    />
                  ) : null
                }
              />
              <CardBody>
                {appts.length ? <AppointmentList rows={appts} subAccountId={subAccountId} showContact={false} viewerId={ctx.userId} /> : <p className="text-sm text-muted">No appointments yet.</p>}
              </CardBody>
            </Card>
          ) : null}

          {canSeePayments ? <PaymentsCard subAccountId={subAccountId} timeZone={ctx.subAccount.timezone} orders={orders} subscriptions={subscriptions} failures={paymentFailures} /> : null}
          {canSeeCourses || canSeeCommunity ? (
            <AccessCard
              subAccountId={subAccountId}
              contactId={contactId}
              courses={courseAccess}
              communities={communityAccess}
              courseChoices={courseChoices}
              communityChoices={communityChoices}
              canCourses={canSeeCourses}
              canCommunity={canSeeCommunity}
              canRemove={canRemove}
              blockedAt={c.portalBlockedAt}
              name={name}
              timeZone={ctx.subAccount.timezone}
            />
          ) : null}
          {canSeeReviews ? (
            <ReviewsCard
              subAccountId={subAccountId}
              contactId={contactId}
              reviews={reviews}
              canSend={ctx.level === "platform_admin" || ctx.permissions.includes("reputation.send")}
              hasEmail={Boolean(c.email)}
              hasPhone={Boolean(c.phone)}
              timeZone={ctx.subAccount.timezone}
            />
          ) : null}

          <Card>
            <CardHeader
              title="Tasks"
              description={tasks.some((t) => t.status === "open") ? `${tasks.filter((t) => t.status === "open").length} open` : "Follow-ups to do for this contact."}
              actions={<AddTaskButton subAccountId={subAccountId} contactId={contactId} people={personOpts} tz={tz} defaultAssignee={ctx.userId} />}
            />
            <CardBody>
              <TaskList subAccountId={subAccountId} tasks={taskItems} people={personOpts} tz={tz} empty="No tasks yet." />
            </CardBody>
          </Card>

          <CallsCard subAccountId={subAccountId} contactId={contactId} calls={calls} tz={tz} userId={ctx.userId} isAdmin={canManage(ctx.level)} />

          <Card>
            <CardHeader title="Notes" description="Meetings and anything worth remembering. Pin the ones the team should see first." />
            <CardBody>
              <ActionForm action={addNoteAction.bind(null, subAccountId, contactId)} resetOnSuccess successMessage="Note added.">
                <Textarea name="body" required rows={3} placeholder="Write a note…" aria-label="New note" />
                <div className="mt-2 flex justify-end">
                  <SubmitButton size="sm">Add note</SubmitButton>
                </div>
              </ActionForm>
              {notes.length === 0 ? (
                <p className="mt-6 flex items-center gap-2 text-sm text-muted">
                  <MessageSquareText className="size-4" /> No notes yet.
                </p>
              ) : (
                <ol className="mt-6 space-y-5 border-l border-line pl-5">
                  {notes.map((n) => {
                    const author = n.authorName ?? n.authorEmail ?? "Someone";
                    return (
                      <li key={n.id} className="relative" data-note={n.pinnedAt ? "pinned" : ""}>
                        <span className="absolute top-0.5 -left-[31px] rounded-full ring-4 ring-surface">
                          <Avatar name={author} size="sm" />
                        </span>
                        <p className="text-xs text-muted">
                          <span className="font-medium text-ink">{author}</span> ·{" "}
                          {zoneTime(n.createdAt, ctx.subAccount.timezone)}
                          {n.pinnedAt ? (
                            <Badge tone="brand" className="ml-2">
                              <Pin className="size-3" /> Pinned
                            </Badge>
                          ) : null}
                        </p>
                        <ActionForm action={pinNoteAction.bind(null, subAccountId, contactId, n.id, !n.pinnedAt)} className="absolute top-0 right-0">
                          <SubmitButton size="sm" variant="ghost" aria-label={n.pinnedAt ? "Unpin this note" : "Pin this note"}>
                            {n.pinnedAt ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
                          </SubmitButton>
                        </ActionForm>
                        <p className="mt-1 text-sm whitespace-pre-wrap text-ink">{n.body}</p>
                      </li>
                    );
                  })}
                </ol>
              )}
            </CardBody>
          </Card>

          <ActivityCard subAccountId={subAccountId} contactId={contactId} items={activity} kind={activityKind} tz={tz} />

          {canManage(ctx.level) ? (
            <Card>
              <CardHeader title="History" description="Changes to this contact, its notes and tasks." />
              <CardBody>
                <ActivityFeed entries={history} compact timeZone={ctx.subAccount.timezone} />
                {metaEvents.length ? (
                  <div className="mt-5 border-t border-line pt-4">
                    <p className="mb-1 text-xs font-medium tracking-wide text-muted uppercase">Meta events</p>
                    <MetaEventLogList entries={metaEvents} subAccountId={subAccountId} showContact={false} timeZone={ctx.subAccount.timezone} />
                  </div>
                ) : null}
              </CardBody>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
