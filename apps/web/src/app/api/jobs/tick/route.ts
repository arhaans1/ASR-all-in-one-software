import { claimDeployWarm, claimPublicCacheTags, pruneMetaEventLog, runCommunityEventReminders, runGroupCourseSchedule, runModuleUnlockEmails, runScheduledCommunityPosts, prunePageVisits, pruneFormVisits, prunePopupVisits, purgeArchived, purgeOrphanFiles, purgeOrphanR2Files,
  emptyStorageTrash, releaseStuckFormChecks, runAppointmentReminders, runBookingHolds, runConversationAi, runMetaAutoEvents, runBroadcasts, decideBroadcastTests, runScheduledMessages, runCustomDomainChecks, runDomainSslAlerts, runDateTriggers, runStaleDealTriggers, runMemberInactiveTriggers, runLevelReachedTriggers, runPaymentChecks, runAbandonedCheckoutTriggers, runInvoiceOverdueTriggers, runTaskDueTriggers, runScheduleTriggers, runDocumentEmails, runInvoiceEmails, runInvoiceReminders, runPaymentFailureEmails, endPayPalCancelled, runSignReminders, runRecurringInvoices, runSupportEmails, runDueWorkflows, runExternalMoves, runFormConfirmations, runFormNotifications, runInboundMedia, runInboxSync, runSendingDomainChecks, runSocialFeeds, runSocialInsights, runSocialOutbox, runMetaInsightsSync, runGaSync, runClaritySync, runGoogleAdsInsightsSync, runTeamAlerts, runIntakeAlerts, runPushNotifications, runCommPush, runCommWebhooks, settleCallRecordings,
  settleMeetings, settleVoiceCalls, syncNotetakerGuests, runWebinarReminders, runAgencyOtpChecks, runWhatsAppRegistrations, imageVariantStore, runImageVariants, tickJobDue, warmPoolerConnections, type TickJob } from "@asr/core";
import { getDatabase, isDatabaseBusy, withService, type UserTx } from "@asr/db";
import { timingSafeEqual } from "node:crypto";
import { kickAiJobs } from "@/lib/ai-jobs";
import { kickMeetings } from "@/lib/meetings";
import { kickCallTranscripts } from "@/lib/call-transcripts";
import { kickVoiceRun } from "@/lib/voice-run";
import { busyAs503 } from "@/lib/database-busy";
import { deploymentId, kickDeployWarm, purgePublicCache, warmAccountPages } from "@/lib/public-cache";
import { appUrl } from "@/lib/app-url";
import { inviteOnboardedOwner } from "@/lib/checkout-onboarding";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  const got = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  return !!secret && got.length === secret.length && timingSafeEqual(Buffer.from(got), Buffer.from(secret));
}

/**
 * Runs due automation steps and the next batch of broadcast emails. Called every minute by the database scheduler (pg_cron + pg_net)
 * with `Authorization: Bearer $CRON_SECRET`. Works through batches for up to ~40 seconds.
 */
async function tick(request: Request) {
  if (!authorized(request)) return new Response("Unauthorized", { status: 401 });
  const db = getDatabase();
  const run = <T,>(fn: (tx: UserTx) => Promise<T>) => withService(db, fn);
  // What nobody waits for runs every 5 or 15 minutes or hourly instead of in every tick (docs/ARCHITECTURE.md "The tick's
  // schedule"). ?all=1 runs everything at once (tests, or by hand).
  const now = new Date();
  const all = new URL(request.url).searchParams.get("all") === "1";
  const due = (job: TickJob) => tickJobDue(job, now, all);
  // Live pages whose content changed (database triggers queue their cache tags): refreshed first (docs/FUNNELS.md "Speed").
  // Also the tick's first question to the database: when it's too busy to answer, the ~40 after it would each wait
  // their turn too, so this run stops here and the next minute's finds the same work still due.
  let staleTags: string[] = [];
  try {
    staleTags = await run((tx) => claimPublicCacheTags(tx));
  } catch (error) {
    if (isDatabaseBusy(error)) throw error;
    console.error("public cache claim failed", error instanceof Error ? error.message : "error");
  }
  // The pooler's server connections stay warm, so the next click doesn't pay for a fresh one (docs/ARCHITECTURE.md
  // "Warm pooler connections"), on this instance's own connections.
  const warmed = !due("warmConnections") ? null : await warmPoolerConnections(db).catch((error) => (console.error("connection warm-up failed", error instanceof Error ? error.message : "error"), null));
  if (staleTags.length) {
    purgePublicCache(staleTags);
    warmAccountPages(staleTags.filter((t) => t.startsWith("site:")).map((t) => t.slice(5)));
  }
  // A new deployment starts with an empty edge cache: its first tick warms every live page (docs/FUNNELS.md "Speed").
  const deployment = deploymentId();
  if (deployment && (await run((tx) => claimDeployWarm(tx, deployment)).catch(() => false))) await kickDeployWarm(await appUrl());
  // Date reminders (birthdays, renewals…) enroll their contacts first, once a day per workflow.
  if (due("dateTriggers")) await runDateTriggers(run).catch((error) => console.error("date triggers failed", error));
  if (due("staleDealTriggers")) await runStaleDealTriggers(run).catch((error) => console.error("stale deal triggers failed", error));
  // Payments whose buyer closed the tab and no webhook told us: counted before anyone is called an abandoned checkout.
  await runPaymentChecks(run, inviteOnboardedOwner, { limit: 10, deadline: Date.now() + 12_000 }).catch((error) => console.error("payment checks failed", error instanceof Error ? error.message : "error"));
  if (due("abandonedCheckoutTriggers")) await runAbandonedCheckoutTriggers(run).catch((error) => console.error("abandoned checkout triggers failed", error));
  if (due("invoiceOverdueTriggers")) await runInvoiceOverdueTriggers(run).catch((error) => console.error("invoice overdue triggers failed", error));
  await runTaskDueTriggers(run).catch((error) => console.error("task due triggers failed", error));
  if (due("memberInactiveTriggers")) await runMemberInactiveTriggers(run).catch((error) => console.error("member inactive triggers failed", error));
  if (due("levelReachedTriggers")) await runLevelReachedTriggers(run).catch((error) => console.error("level reached triggers failed", error));
  await runScheduleTriggers(run).catch((error) => console.error("schedule triggers failed", error));
  // AI generator jobs run in their own, longer request.
  await kickAiJobs();
  // Call recordings whose page went away are closed, and any that wait are joined and transcribed in a run of their own.
  const callRecordings = await settleCallRecordings(run).catch((error) => (console.error("call recordings failed", error instanceof Error ? error.message : "error"), 0));
  if (callRecordings) await kickCallTranscripts();
  // Meetings the notetaker never got to are closed, and finished ones are transcribed and summed up in a run of their own.
  const meetings = await settleMeetings(run).catch((error) => (console.error("meetings failed", error instanceof Error ? error.message : "error"), 0));
  if (meetings) await kickMeetings();
  // Calls with the voice Account Manager whose page went away are ended, and those waiting for a summary get one.
  const voiceCalls = await settleVoiceCalls(run).catch((error) => (console.error("voice calls failed", error instanceof Error ? error.message : "error"), 0));
  if (voiceCalls) await kickVoiceRun();
  const started = Date.now();
  const total = { claimed: 0, completed: 0, waiting: 0, failed: 0, batches: 0, emails: 0 };
  // Several runs at once (docs/ARCHITECTURE.md "Runner"). No step starts after the deadline, counted from the request's own
  // start, and a call to an outside service is over within 20 s: one begun just before it still ends under maxDuration.
  const deadline = Math.max(started + 5_000, Math.min(started + 40_000, now.getTime() + 38_000));
  while (Date.now() < deadline) {
    const r = await runDueWorkflows(run, {}, 50, { deadline });
    total.batches += 1;
    total.claimed += r.claimed;
    total.completed += r.completed;
    total.waiting += r.waiting;
    total.failed += r.failed;
    if (r.claimed === 0) break;
  }
  // "Send later" messages from Conversations that are due.
  const scheduled = await runScheduledMessages(run).catch((error) => (console.error("scheduled messages failed", error instanceof Error ? error.message : "error"), null));
  // Broadcast emails: one batch per minute keeps sending gentle on clients' mail servers.
  await decideBroadcastTests(run).catch((error) => console.error("broadcast A/B tests failed", error instanceof Error ? error.message : "error"));
  const b = await runBroadcasts(run);
  total.emails = b.sent;
  const reminders = await runWebinarReminders(run);
  total.emails += reminders.sent;
  // Community event reminders (a day / an hour before), from the client's own email.
  const eventReminders = await runCommunityEventReminders(run).catch((error) => (console.error("event reminders failed", error instanceof Error ? error.message : "error"), null));
  if (eventReminders) total.emails += eventReminders.sent;
  // "A new module is open" emails when a module opens for a member by drip.
  const unlockEmails = due("moduleUnlockEmails") ? await runModuleUnlockEmails(run).catch((error) => (console.error("module unlock emails failed", error instanceof Error ? error.message : "error"), null)) : null;
  if (unlockEmails) total.emails += unlockEmails.sent;
  // Courses a group gives later (days after joining, on a date) whose time has come.
  if (due("groupCourseSchedule")) await runGroupCourseSchedule(run).catch((error) => console.error("group course schedule failed", error instanceof Error ? error.message : "error"));
  // Scheduled community posts whose time has come.
  const communityPosts = await runScheduledCommunityPosts(run).catch((error) => (console.error("scheduled community posts failed", error instanceof Error ? error.message : "error"), null));
  // Bookings the host moved in their own Google / Outlook calendar move here too (before reminders,
  // so the visitor's fresh confirmation carries the new time).
  const moves = await runExternalMoves(run, { limit: 15, deadline: started + 45_000 }).catch((error) => (console.error("calendar move checks failed", error), null));
  // The notetaker is put on (or taken off) the events of meetings it records.
  const notetakerGuests = await syncNotetakerGuests(run, { deadline: started + 46_000 }).catch((error) => (console.error("notetaker guests failed", error instanceof Error ? error.message : "error"), null));
  // Form responses whose AI answer check never finished are let through, so no lead is lost (docs/FORMS.md).
  await releaseStuckFormChecks(run).catch((error) => console.error("stuck form checks failed", error instanceof Error ? error.message : "error"));
  // New form responses emailed to the team members each form names.
  const formAlerts = await runFormNotifications(run).catch((error) => (console.error("form notifications failed", error), null));
  // WhatsApp (QR) numbers down for 15 minutes alert their owner and the admins (in the app and by email).
  const teamAlerts = await runTeamAlerts(run).catch((error) => (console.error("team alerts failed", error instanceof Error ? error.message : "error"), null));
  // Newly submitted onboarding forms emailed to the agency's own address and its alert emails.
  const intakeAlerts = await runIntakeAlerts(run).catch((error) => (console.error("intake alerts failed", error instanceof Error ? error.message : "error"), null));
  if (intakeAlerts) total.emails += intakeAlerts.sent;
  // Push notifications on people's devices: team alerts and new messages in conversations assigned to them (docs/PUSH.md).
  const push = await runPushNotifications(run, { deadline: started + 50_000 }).catch((error) => (console.error("push notifications failed", error instanceof Error ? error.message : "error"), null));
  // Client Hub and Team Chat messages, pushed to the people in the chat (docs/COMM-HUB.md "Push").
  const commPush = await runCommPush(run, { deadline: started + 50_000 }).catch((error) => (console.error("chat push failed", error instanceof Error ? error.message : "error"), null));
  // Team Chat webhooks for messages whose own request didn't send them (docs/COMM-HUB.md "Webhooks"). Never throws.
  const commWebhooks = await runCommWebhooks(run);
  // Confirmation emails to the people who filled forms in (forms that switched it on).
  const formConfirmations = await runFormConfirmations(run).catch((error) => (console.error("form confirmations failed", error), null));
  if (formConfirmations) total.emails += formConfirmations.sent;
  // Paid invoices made by online payments (and subscription charges), emailed to the client.
  const documentEmails = due("documentEmails") ? await runDocumentEmails(run, { limit: 50 }).catch((error) => (console.error("document emails failed", error), null)) : null;
  if (documentEmails) total.emails += documentEmails.sent;
  // GST invoices and credit notes emailed to the buyer when they're issued (Business profile can turn it off).
  const invoiceEmails = due("invoiceEmails") ? await runInvoiceEmails(run, { limit: 50 }).catch((error) => (console.error("invoice emails failed", error), null)) : null;
  if (invoiceEmails) total.emails += invoiceEmails.sent;
  const paymentFailureEmails = due("paymentFailureEmails") ? await runPaymentFailureEmails(run, { limit: 50 }).catch((error) => (console.error("payment failure emails failed", error), null)) : null;
  if (paymentFailureEmails) total.emails += paymentFailureEmails.sent;
  // PayPal subscriptions cancelled for the end of the paid period, once it's over.
  if (due("paypalCancelled")) await endPayPalCancelled(run).catch((error) => console.error("paypal cancellations failed", error instanceof Error ? error.message : "error"));
  // Payment reminders for unpaid invoices around their due date (accounts that turned them on).
  const invoiceReminders = due("invoiceReminders") ? await runInvoiceReminders(run, { limit: 75 }).catch((error) => (console.error("invoice reminders failed", error), null)) : null;
  if (invoiceReminders) total.emails += invoiceReminders.sent;
  // Reminders to sign for proposals, estimates and contracts nobody has answered yet (accounts that turned them on).
  const signReminders = due("signReminders") ? await runSignReminders(run, { limit: 75 }).catch((error) => (console.error("sign reminders failed", error instanceof Error ? error.message : "error"), null)) : null;
  if (signReminders) total.emails += signReminders.sent;
  // Recurring invoices whose date has come: made from their template and emailed (docs/DOCUMENTS.md "Recurring invoices").
  const recurringInvoices = due("recurringInvoices") ? await runRecurringInvoices(run, { limit: 50 }).catch((error) => (console.error("recurring invoices failed", error instanceof Error ? error.message : "error"), null)) : null;
  if (recurringInvoices) total.emails += recurringInvoices.sent;
  // Support tickets (docs/SUPPORT.md): copies of new tickets and staff replies to customers, unread notices to staff.
  const supportEmails = due("supportEmails") ? await runSupportEmails(run).catch((error) => (console.error("support emails failed", error instanceof Error ? error.message : "error"), null)) : null;
  if (supportEmails) total.emails += supportEmails.sent;
  // Paid bookings not paid within 30 minutes give their slot back.
  const holdsReleased = due("bookingHolds") ? await runBookingHolds(run).catch((error) => (console.error("booking holds failed", error), 0)) : 0;
  // Booking confirmations and reminders (email / WhatsApp).
  const booking = await runAppointmentReminders(run);
  total.emails += booking.sent;
  // Sending domains waiting for their DNS records (checked with Amazon SES every 10 minutes).
  const domains = due("sendingDomains") ? await runSendingDomainChecks(run).catch((error) => (console.error("domain checks failed", error), 0)) : 0;
  // Clients' custom domains: DNS, SSL certificates (asked for and retried) and a daily re-check; then the agency is emailed
  // about certificates that need someone (docs/FUNNELS.md "Connecting a domain"). Every minute: retries start 2 minutes apart.
  const customDomains = await runCustomDomainChecks(run, 20, { deadline: started + 35_000 }).catch((error) => (console.error("custom domain checks failed", error), null));
  const domainAlerts = await runDomainSslAlerts(run).catch((error) => (console.error("domain alerts failed", error instanceof Error ? error.message : "error"), null));
  if (domainAlerts) total.emails += domainAlerts.sent;
  // Incoming WhatsApp photos, videos, voice notes and documents saved onto their messages.
  const inboundMedia = await runInboundMedia(run).catch((error) => (console.error("incoming WhatsApp files failed", error instanceof Error ? error.message : "error"), null));
  // AI replies left over from the chat / WhatsApp routes, and WhatsApp (QR) messages (docs/CONVERSATIONS.md "AI replies").
  const conversationAi = await runConversationAi(run, {}, { limit: 10, deadline: started + 40_000 }).catch((error) => (console.error("conversation AI failed", error instanceof Error ? error.message : "error"), null));
  // Incoming email from clients' mailboxes (IMAP), while there's time left in this run.
  const inbox = await runInboxSync(run, { deadline: started + 48_000 }).catch((error) => (console.error("inbox sync failed", error), null));
  // The Meta events delivery log keeps 90 days.
  // Automatic Meta events (form submits, bookings, payments, trials, webinar sign-ups) queued by the database.
  const metaAuto = await runMetaAutoEvents(run).catch((error) => (console.error("meta auto events failed", error instanceof Error ? error.message : "error"), null));
  const metaLogPruned = due("metaLogPrune") ? await pruneMetaEventLog(run, 5000).catch((error) => (console.error("meta log prune failed", error), 0)) : 0;
  // Page views for funnel stats keep 100 days (docs/FUNNELS.md "Stats"), a batch every 15 minutes.
  const pageViewsPruned = due("pageVisitsPrune") ? await prunePageVisits(run).catch((error) => (console.error("page views prune failed", error instanceof Error ? error.message : "error"), 0)) : 0;
  // Form analytics keep 100 days too (docs/FORMS.md "Analytics").
  const formViewsPruned = due("formVisitsPrune") ? await pruneFormVisits(run).catch((error) => (console.error("form views prune failed", error instanceof Error ? error.message : "error"), 0)) : 0;
  const popupViewsPruned = due("popupVisitsPrune") ? await prunePopupVisits(run).catch((error) => (console.error("pop-up numbers prune failed", error instanceof Error ? error.message : "error"), 0)) : 0;
  // Facebook / Instagram replies and DMs that Meta was too busy for (rate limits), tried again (docs/SOCIAL.md).
  const waRegistrations = due("waRegistrations") ? await runWhatsAppRegistrations(run, { limit: 10 }).catch((error) => (console.error("whatsapp registrations failed", error instanceof Error ? error.message : "error"), null)) : null;
  // Agencies' own WhatsApp numbers for sign-in codes: pending registrations and their code template's review (docs/ARCHITECTURE.md).
  const agencyOtp = due("agencyOtpChecks") ? await runAgencyOtpChecks(run, { limit: 5 }).catch((error) => (console.error("agency otp checks failed", error instanceof Error ? error.message : "error"), null)) : null;
  const socialOutbox = await runSocialOutbox(run).catch((error) => (console.error("social outbox failed", error instanceof Error ? error.message : "error"), null));
  // Post insights and follower counts that are due (a batch every 5 minutes; the worker does the same once updated).
  const socialInsights = due("socialInsights") && Date.now() - started < 30_000 ? await runSocialInsights(run, { limit: 20 }).catch((error) => (console.error("social insights failed", error instanceof Error ? error.message : "error"), null)) : null;
  // RSS feeds in the social planner: each about once an hour; new items become posts (docs/SOCIAL.md "RSS feeds").
  const socialFeeds = due("socialFeeds") && Date.now() - started < 50_000 ? await runSocialFeeds(run, {}, { limit: 25, deadline: started + 52_000 }).catch((error) => (console.error("social feeds failed", error instanceof Error ? error.message : "error"), null)) : null;
  // Meta Ads daily insights: each linked ad account's last 3 days about once an hour, and one 14-day step of its history
  // until it's filled back (docs/META_ADS.md "Daily insights"). A batch every 5 minutes; Meta's rate limit waits.
  const metaInsights = due("metaInsights") && Date.now() - started < 45_000 ? await runMetaInsightsSync(run, { limit: 15, deadline: started + 52_000 }).catch((error) => (console.error("meta insights failed", error instanceof Error ? error.message : "error"), null)) : null;
  // Google Analytics (GA4) daily snapshots: each linked property's last 3 days about once an hour, then a 30-day step of
  // its history until it's filled back (docs/GOOGLE_ANALYTICS.md "Daily snapshots"). A batch every 5 minutes.
  const gaSync = due("gaSync") && Date.now() - started < 46_000 ? await runGaSync(run, { limit: 15, deadline: started + 52_000 }).catch((error) => (console.error("ga sync failed", error instanceof Error ? error.message : "error"), null)) : null;
  // Google Ads (and YouTube) daily insights: each linked customer account's last 3 days about once an hour, and one
  // 14-day step of its history back to 90 days (docs/GOOGLE_ADS.md "Daily insights"). Google's rate limit waits.
  const googleAdsInsights = due("googleAdsInsights") && Date.now() - started < 47_000 ? await runGoogleAdsInsightsSync(run, { limit: 15, deadline: started + 53_000 }).catch((error) => (console.error("google ads insights failed", error instanceof Error ? error.message : "error"), null)) : null;
  // Microsoft Clarity's UX numbers: each connected project's last 24 hours, once a day (Clarity allows 10 export requests a
  // day per project; app.clarity_sync_claim keeps the server to 8 and a person's refresh to one an hour; docs/CLARITY.md).
  const claritySync = due("claritySync") && Date.now() - started < 47_000 ? await runClaritySync(run, { limit: 20, deadline: started + 53_000 }).catch((error) => (console.error("clarity sync failed", error instanceof Error ? error.message : "error"), null)) : null;
  // Stored WebP copies of new Library images (and, a batch every 5 minutes, of older ones): published pages use them instead of
  // resizing on a visit (docs/FUNNELS.md "Speed"). Written with the server key: a background job without a person.
  const imageCopies = due("imageCopies") && Date.now() - started < 45_000 ? await runImageVariants(run, imageVariantStore(), { limit: 15, deadline: started + 50_000 }).catch((error) => (console.error("image copies failed", error instanceof Error ? error.message : "error"), null)) : null;
  // Agencies and client accounts deleted (archived) 7 days ago are removed for good, every 15 minutes.
  const purged = due("purgeArchived") ? await purgeArchived(run).catch((error) => (console.error("purge failed", error instanceof Error ? error.message : "error"), 0)) : 0;
  // Then the Storage files of places that no longer exist (privacy policy: nothing kept beyond 7 days).
  const filesPurged = due("purgeFiles") ? await purgeOrphanFiles(run).catch((error) => (console.error("file purge failed", error instanceof Error ? error.message : "error"), 0)) : 0;
  // And their files in Cloudflare R2, when it's set up (docs/R2.md), once an hour.
  const r2FilesPurged = due("purgeR2Files") ? await purgeOrphanR2Files(run).catch((error) => (console.error("R2 file purge failed", error instanceof Error ? error.message : "error"), 0)) : 0;
  // Files removed from contacts (or gone with their contact), a batch every 5 minutes.
  const trashEmptied = due("storageTrash") ? await emptyStorageTrash(run, undefined, 1000).catch((error) => (console.error("storage trash failed", error instanceof Error ? error.message : "error"), 0)) : 0;
  return Response.json({ ...total, warmed, pagesRefreshed: staleTags.length, purged, filesPurged, r2FilesPurged, trashEmptied, scheduled, inboundMedia, conversationAi, domains, customDomains, domainAlerts, inbox, moves, formAlerts, teamAlerts, intakeAlerts, push, commPush, commWebhooks, formConfirmations, documentEmails, invoiceEmails, paymentFailureEmails, invoiceReminders, signReminders, recurringInvoices, supportEmails, holdsReleased, metaAuto, metaLogPruned, pageViewsPruned, formViewsPruned, popupViewsPruned, waRegistrations, agencyOtp, socialOutbox, socialInsights, socialFeeds, metaInsights, gaSync, googleAdsInsights, claritySync, communityPosts, imageCopies, callRecordings, meetings, notetakerGuests });
}

const guarded = busyAs503(tick);
export { guarded as GET, guarded as POST };
