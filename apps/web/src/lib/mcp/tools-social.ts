import "server-only";
import {
  checkSocialFeedNow,
  createSocialPost,
  decideSocialPost,
  deleteSocialFeed,
  deleteSocialPost,
  getSocialPost,
  getSocialSettings,
  importSocialPosts,
  publishSocialPostNow,
  removeSocialAccount,
  rescheduleSocialPost,
  retrySocialPost,
  runSocialInsights,
  saveSocialSettings,
  SOCIAL_IMPORT_MAX_ROWS,
  subscribeSocialWebhooks,
  listMedia,
  listLeadForms,
  listSocialAccounts,
  listSocialFeedItems,
  listSocialFeeds,
  listSocialLeads,
  listSocialPosts,
  saveSocialFeed,
  setSocialFeedActive,
  socialLeadsEnabled,
  SOCIAL_FEED_DEFAULT_TEMPLATE,
  SOCIAL_FORMATS,
  SOCIAL_MAX_MEDIA,
  updateSocialPost,
  UserFacingError,
  type SocialPostItem,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * The social planner (docs/SOCIAL.md): Facebook Pages and Instagram accounts connected in the app. Every change runs as
 * the connected person, so RLS and app.social_post_rules decide what they may do (approval when the account requires
 * it). Posts go out from the planner's publisher at their time; retry_social_post sends a failed one again at once.
 */

const DAY = 86_400_000;
const when = z.string().datetime({ offset: true });

/** A post as the connector shows it: the media as library links, and each account's status and link. */
function view(p: SocialPostItem, origin: string, sub: string) {
  return {
    id: p.id,
    status: p.status,
    body: p.body,
    format: p.format,
    firstComment: p.firstComment,
    scheduledAt: p.scheduledAt,
    media: p.media.map((m) => ({ url: m.url, kind: m.kind })),
    approval: p.approvalStatus === "none" ? null : { status: p.approvalStatus, note: p.approvalNote },
    publishedAt: p.publishedAt,
    accounts: p.targets.map((t) => ({ accountId: t.accountId, platform: t.platform, name: t.accountName, text: t.bodyOverride, status: t.status, error: t.lastError, link: t.permalink, insights: t.insights })),
    url: `${origin}/s/${sub}/social`,
  };
}

/** Library ids → the storage paths a post keeps (images and videos that aren't archived). */
async function mediaPaths(tx: UserTx, sub: string, ids: string[]) {
  if (!ids.length) return [];
  const items = await listMedia(tx, sub, { kind: "all" });
  return ids.map((id) => {
    const m = items.find((i) => i.id === id);
    if (!m) throw new UserFacingError(`No file with id ${id} among the media library's 500 newest images and videos (upload_media adds one and returns its id).`);
    return { path: m.path };
  });
}

export function socialTools(tool: ToolFn, ctx: McpCtx) {
  const account = async (sub?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "social");
    return a;
  };
  const postArgs = {
    body: z.string().max(5000).optional().describe("The post's text (Instagram: up to 2,200 characters and 30 hashtags)"),
    media_ids: z.array(z.uuid()).max(SOCIAL_MAX_MEDIA).optional().describe("Media library ids (upload_media) in order: images (several = a carousel) or one video. Instagram needs at least one."),
    format: z.enum(SOCIAL_FORMATS).optional().describe("post (default) or reel (one video)"),
    first_comment: z.string().max(2200).nullable().optional().describe("Posted as the first comment, e.g. hashtags or a link"),
    account_ids: z.array(z.uuid()).max(30).optional().describe("Connected accounts to post to (list_social_accounts)"),
    account_texts: z.record(z.uuid(), z.string().max(5000)).optional().describe("Different text for some accounts: account id → text"),
    scheduled_at: when.nullable().optional().describe("When it goes out, ISO date-time with offset, e.g. 2026-12-20T10:00:00+05:30"),
    action: z
      .enum(["draft", "approval", "schedule"])
      .default("draft")
      .describe("draft: save only; approval: send to an approver (scheduled_at optional: empty = as soon as approved); schedule: goes out at scheduled_at (accounts that need approval refuse this)"),
  };

  tool(
    "list_social_accounts",
    "The Facebook Pages and Instagram accounts connected to the social planner (Social planner → Accounts in the app; connecting happens there), with followers and status, and whether posts need approval before they're scheduled.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const [accounts, settings] = await ctx.as((tx) => Promise.all([listSocialAccounts(tx, sub), getSocialSettings(tx, sub)]));
      return {
        accounts: accounts.map((x) => ({ id: x.id, platform: x.platform, name: x.name, username: x.username, followers: x.followersCount, status: x.status, error: x.lastError })),
        requireApproval: settings.requireApproval,
        url: `${ctx.origin}/s/${sub}/social/accounts`,
      };
    },
    { readOnly: true },
  );

  tool(
    "list_social_posts",
    "Social planner posts planned or posted between from and to (default: the last 7 days to 30 days ahead; at most 120 days), oldest first, with each account's status, link and insights. include_undated adds drafts without a date.",
    { ...subArg, from: when.optional(), to: when.optional(), include_undated: z.boolean().default(true), status: z.enum(["draft", "pending_approval", "scheduled", "publishing", "posted", "partial", "failed"]).optional() },
    async ({ sub_account_id, from, to, include_undated, status }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const start = from ? new Date(from) : new Date(Date.now() - 7 * DAY);
      const end = to ? new Date(to) : new Date(start.getTime() + 37 * DAY);
      if (end <= start) throw new UserFacingError("to must be after from.");
      if (end.getTime() - start.getTime() > 120 * DAY) throw new UserFacingError("Ask for at most 120 days at a time.");
      const posts = await ctx.as((tx) => listSocialPosts(tx, sub, { from: start, to: end, undated: include_undated }));
      return posts.filter((p) => !status || p.status === status).map((p) => view(p, ctx.origin, sub));
    },
    { readOnly: true },
  );

  tool(
    "create_social_post",
    "Create a social planner post for Facebook Pages and Instagram: save it as a draft, send it for approval, or schedule it. The text, media and accounts are checked against Meta's limits first (errors say what to fix). Confirm the text, accounts and time with the user before scheduling.",
    { ...subArg, ...postArgs },
    async ({ sub_account_id, body, media_ids, format, first_comment, account_ids, account_texts, scheduled_at, action }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const post = await ctx.as(async (tx) => {
        const media = await mediaPaths(tx, sub, media_ids ?? []);
        const id = await createSocialPost(tx, a.scope, { body: body ?? "", media, format, firstComment: first_comment ?? null, accountIds: account_ids ?? [], overrides: account_texts ?? {}, scheduledAt: scheduled_at ?? null }, action);
        return getSocialPost(tx, sub, id!);
      });
      return view(post!, ctx.origin, sub);
    },
  );

  tool(
    "update_social_post",
    "Change a post that hasn't gone out (or a failed one): only what you pass changes; action decides its new status (draft, approval or schedule). A failed post scheduled again retries the accounts that failed.",
    { ...subArg, post_id: z.uuid(), ...postArgs },
    async ({ sub_account_id, post_id, body, media_ids, format, first_comment, account_ids, account_texts, scheduled_at, action }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const post = await ctx.as(async (tx) => {
        const cur = await getSocialPost(tx, sub, post_id);
        if (!cur) throw new UserFacingError("No social post with that id (list_social_posts shows them).");
        const media = media_ids ? await mediaPaths(tx, sub, media_ids) : cur.media.map((m) => ({ path: m.path }));
        const accountIds = account_ids ?? cur.targets.map((t) => t.accountId);
        const current = Object.fromEntries(cur.targets.filter((t) => t.bodyOverride).map((t) => [t.accountId, t.bodyOverride!]));
        await updateSocialPost(
          tx,
          a.scope,
          post_id,
          {
            body: body ?? cur.body,
            media,
            format: format ?? cur.format,
            firstComment: first_comment === undefined ? cur.firstComment : first_comment,
            accountIds,
            overrides: account_texts ?? current,
            scheduledAt: scheduled_at === undefined ? cur.scheduledAt : scheduled_at,
          },
          action,
        );
        return getSocialPost(tx, sub, post_id);
      });
      return view(post!, ctx.origin, sub);
    },
  );

  tool(
    "review_social_post",
    "Approve a post that's waiting for approval (it's scheduled for its time, or now if that has passed or it had none), or ask for changes with a note (it goes back to a draft). Only people who can approve posts here.",
    { ...subArg, post_id: z.uuid(), decision: z.enum(["approve", "reject"]), note: z.string().max(1000).optional().describe("Required to ask for changes") },
    async ({ sub_account_id, post_id, decision, note }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const post = await ctx.as(async (tx) => {
        await decideSocialPost(tx, sub, post_id, decision, note ?? null);
        return getSocialPost(tx, sub, post_id);
      });
      return view(post!, ctx.origin, sub);
    },
  );

  tool(
    "delete_social_post",
    "Remove a post from the planner. Anything already published stays on Facebook / Instagram. Ask the user first.",
    { ...subArg, post_id: z.uuid() },
    async ({ sub_account_id, post_id }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => deleteSocialPost(tx, a.scope.subAccountId, post_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "reschedule_social_post",
    "Move a post to another time without changing anything else (like dragging it on the planner's calendar): its status and approval stay. Published posts can't move; a scheduled one only to a time that hasn't passed.",
    { ...subArg, post_id: z.uuid(), scheduled_at: when.describe("The new time, ISO date-time with offset, e.g. 2026-12-20T10:00:00+05:30") },
    async ({ sub_account_id, post_id, scheduled_at }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const post = await ctx.as(async (tx) => {
        await rescheduleSocialPost(tx, sub, post_id, scheduled_at);
        return getSocialPost(tx, sub, post_id);
      });
      return view(post!, ctx.origin, sub);
    },
  );

  tool(
    "retry_social_post",
    "Try a failed (or partly failed) post again now: the accounts it failed on are queued and published at once (the publisher carries on with anything slower, like videos). Accounts it already went out on aren't posted again. Ask the user first.",
    { ...subArg, post_id: z.uuid() },
    async ({ sub_account_id, post_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      await ctx.as((tx) => retrySocialPost(tx, sub, post_id));
      // As "Try again" in the app: not lost if this fails, the post is scheduled for now and the publisher picks it up.
      await publishSocialPostNow(ctx.service, post_id).catch(() => undefined);
      const post = await ctx.as((tx) => getSocialPost(tx, sub, post_id));
      return view(post!, ctx.origin, sub);
    },
  );

  tool(
    "remove_social_account",
    "Disconnect a Facebook Page or Instagram account from the social planner (list_social_accounts). Posts already published stay on Facebook / Instagram; posts queued only for it go. Connecting it again happens in the app. Ask the user first.",
    { ...subArg, account_id: z.uuid() },
    async ({ sub_account_id, account_id }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => removeSocialAccount(tx, a.scope.subAccountId, account_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "update_social_settings",
    "The social planner's settings (Social planner → Accounts → Settings): require_approval on means every post must be approved by someone who can approve posts before it's scheduled.",
    { ...subArg, require_approval: z.boolean() },
    async ({ sub_account_id, require_approval }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const settings = await ctx.as(async (tx) => {
        await saveSocialSettings(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, { requireApproval: require_approval });
        return getSocialSettings(tx, sub);
      });
      return { requireApproval: settings.requireApproval };
    },
  );

  tool(
    "turn_on_social_comments",
    "Turn on comments and messages for connected Facebook Pages (and their Instagram accounts), so they arrive in Conversations (\"Turn on comments and messages\" in the app). Leave account_ids out for every connected account. Needs permission to manage social accounts.",
    { ...subArg, account_ids: z.array(z.uuid()).max(50).optional().describe("Connected accounts (list_social_accounts); empty = all") },
    async ({ sub_account_id, account_ids }) => {
      const a = await account(sub_account_id);
      if (a.level !== "platform_admin" && !a.permissions?.includes("social.manage")) throw new UserFacingError("You don't have permission to manage social accounts.");
      const r = await subscribeSocialWebhooks(ctx.service, a.scope.subAccountId, { accountIds: account_ids?.length ? account_ids : undefined });
      if (!r.on && r.failed) throw new UserFacingError(`Facebook said: ${r.errors[0]?.slice(0, 200) ?? "it didn't work"}. Reconnect the account in the app and try again.`);
      return { pagesOn: r.on, pagesFailed: r.failed, errors: r.errors.map((e) => e.slice(0, 200)) };
    },
  );

  tool(
    "refresh_social_insights",
    "Read a published post's numbers (reach, likes, comments, shares) from Facebook / Instagram now, then return the post with them (\"Refresh numbers\" in the app; at most every 2 minutes per post).",
    { ...subArg, post_id: z.uuid() },
    async ({ sub_account_id, post_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      // Only someone who can see the post (RLS) can ask for its numbers.
      const seen = await ctx.as((tx) => getSocialPost(tx, sub, post_id));
      if (!seen) throw new UserFacingError("No social post with that id (list_social_posts shows them).");
      const r = await runSocialInsights(ctx.service, { postId: post_id, limit: 10, subAccountId: sub });
      const post = await ctx.as((tx) => getSocialPost(tx, sub, post_id));
      return { ...view(post!, ctx.origin, sub), refreshed: r.posts, failed: r.failed, rateLimited: r.rateLimited };
    },
  );

  tool(
    "import_social_posts",
    `Bulk upload: one post per row (up to ${SOCIAL_IMPORT_MAX_ROWS}), all to the same accounts, saved as drafts, sent for approval or scheduled (Social planner → Bulk upload in the app). Dates and times are in the client account's time zone. Rows with problems are reported by row number (the first row is 2, as under a CSV header) and the rest are still added.`,
    {
      ...subArg,
      rows: z
        .array(
          z.object({
            date: z.string().max(40).describe("2026-12-25 or 25/12/2026; empty = no time (drafts and approval only)"),
            time: z.string().max(40).describe("e.g. 10:00 or 6:30 pm; empty when date is empty"),
            text: z.string().max(5000),
            first_comment: z.string().max(2200).nullable().optional(),
            media: z.string().max(5000).nullable().optional().describe("Media library file names or links, separated by ; or |"),
          }),
        )
        .min(1)
        .max(SOCIAL_IMPORT_MAX_ROWS),
      account_ids: z.array(z.uuid()).max(30).describe("Connected accounts to post to (list_social_accounts); needed unless action is draft"),
      action: z.enum(["draft", "approval", "schedule"]).default("draft"),
    },
    async ({ sub_account_id, rows, account_ids, action }) => {
      const a = await account(sub_account_id);
      const input = { rows: rows.map((r) => ({ date: r.date, time: r.time, text: r.text, firstComment: r.first_comment ?? null, media: r.media ?? null })), accountIds: account_ids, action };
      const result = await ctx.as((tx) => importSocialPosts(tx, a.scope, input, a.subAccount?.timezone || "Asia/Kolkata"));
      return { ...result, url: `${ctx.origin}/s/${a.scope.subAccountId}/social` };
    },
  );

  // ── RSS feeds (docs/SOCIAL.md "RSS feeds") ──
  const feedsUrl = (sub: string) => `${ctx.origin}/s/${sub}/social/feeds`;

  tool(
    "list_social_feeds",
    "The social planner's RSS feeds (blog or YouTube feeds turned into posts about once an hour): address, accounts, what happens to new items (draft, approval or schedule at a daily time), the post text, on / off, last check and error, and posts made. With feed_id, also that feed's latest items and what became of them.",
    { ...subArg, feed_id: z.uuid().optional() },
    async ({ sub_account_id, feed_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const feeds = await listSocialFeeds(tx, sub);
        if (!feed_id) return { feeds, url: feedsUrl(sub) };
        const feed = feeds.find((f) => f.id === feed_id);
        if (!feed) throw new UserFacingError("No feed with that id (list_social_feeds shows them).");
        return { feed, items: await listSocialFeedItems(tx, sub, feed_id), url: feedsUrl(sub) };
      });
    },
    { readOnly: true },
  );

  tool(
    "save_social_feed",
    `Add an RSS feed to the social planner, or change one (feed_id; only what you pass changes). The address is read first, so a wrong one is refused. New items become posts with template's text ({{title}}, {{link}}, {{summary}}; default "${SOCIAL_FEED_DEFAULT_TEMPLATE.replace(/\n/g, "\\n")}"): action draft (any account), approval or schedule (Facebook Pages only; with post_at, one a day at that time on the account's clock, otherwise as soon as found). Items already in the feed when it's added are only remembered, and each read makes at most 5 posts. Confirm with the user before turning on approval or schedule.`,
    {
      ...subArg,
      feed_id: z.uuid().optional(),
      url: z.string().max(1000).optional().describe("The feed's https:// address (needed to add one)"),
      name: z.string().max(100).optional().describe("Defaults to the feed's own title"),
      account_ids: z.array(z.uuid()).max(30).optional().describe("Connected accounts (list_social_accounts)"),
      action: z.enum(["draft", "approval", "schedule"]).optional(),
      post_at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM").nullable().optional().describe("For approval / schedule: one post a day at this time (HH:MM); empty = as soon as an item is found"),
      template: z.string().max(2000).optional(),
      active: z.boolean().optional(),
    },
    async ({ sub_account_id, feed_id, url, name, account_ids, action, post_at, template, active }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const id = await ctx.as(async (tx) => {
        let cur = null;
        if (feed_id) {
          cur = (await listSocialFeeds(tx, sub)).find((f) => f.id === feed_id);
          if (!cur) throw new UserFacingError("No feed with that id (list_social_feeds shows them).");
        } else if (!url) throw new UserFacingError("Give the feed's url to add it.");
        return saveSocialFeed(tx, a.scope, feed_id ?? null, {
          url: url ?? cur!.url,
          name: name ?? cur?.name ?? "",
          accountIds: account_ids ?? cur?.accountIds ?? [],
          action: action ?? cur?.action ?? "draft",
          postAt: post_at === undefined ? (cur?.postAt ?? null) : post_at,
          template: template ?? cur?.template ?? SOCIAL_FEED_DEFAULT_TEMPLATE,
          active: active ?? cur?.active ?? true,
        });
      });
      const feed = await ctx.as(async (tx) => (await listSocialFeeds(tx, sub)).find((f) => f.id === id));
      return { feed, url: feedsUrl(sub) };
    },
  );

  tool(
    "set_social_feed_status",
    "Turn an RSS feed on or off, or check it now (check_now: read at the next jobs tick, within a minute; the feed must be on).",
    { ...subArg, feed_id: z.uuid(), active: z.boolean().optional(), check_now: z.boolean().optional() },
    async ({ sub_account_id, feed_id, active, check_now }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      if (active === undefined && !check_now) throw new UserFacingError("Pass active, check_now or both.");
      await ctx.as(async (tx) => {
        if (active !== undefined) await setSocialFeedActive(tx, sub, feed_id, active);
        if (check_now) await checkSocialFeedNow(tx, sub, feed_id);
      });
      return { ok: true };
    },
  );

  tool(
    "delete_social_feed",
    "Remove an RSS feed. Posts it already made stay in the planner. Ask the user first.",
    { ...subArg, feed_id: z.uuid() },
    async ({ sub_account_id, feed_id }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => deleteSocialFeed(tx, a.scope.subAccountId, feed_id));
      return { ok: true };
    },
    { destructive: true },
  );

  // Facebook Lead Ads (docs/SOCIAL.md "Lead forms"): leads arrive by Meta's webhook; here they're read only. People with
  // Contacts see them (RLS decides which contacts).
  const leadsAccount = async (sub?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "contacts");
    return a;
  };

  tool(
    "list_facebook_lead_forms",
    "Facebook Lead Ads forms that have sent leads to this client account (newest first), with the connected Page they came through. Use a form id in list_facebook_leads or in the \"facebook_lead_form\" automation trigger's forms. Off (empty, enabled false) until Facebook lead forms are switched on for the app.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await leadsAccount(sub_account_id);
      const forms = await ctx.as((tx) => listLeadForms(tx, a.scope.subAccountId));
      return { enabled: socialLeadsEnabled(), forms: forms.map((f) => ({ id: f.id, name: f.name, accountId: f.accountId })) };
    },
    { readOnly: true },
  );

  tool(
    "list_facebook_leads",
    "The latest Facebook Lead Ads leads (newest first): the contact they were matched to or added as, the form, ad and campaign, the Page, every answer, and when it was sent. Narrow to one form (list_facebook_lead_forms) or one contact. Leads are added by Meta's webhook only; there's no create or delete.",
    { ...subArg, form_id: z.string().regex(/^[0-9]{1,30}$/).optional(), contact_id: z.uuid().optional(), limit: z.number().int().min(1).max(200).default(50) },
    async ({ sub_account_id, form_id, contact_id, limit }) => {
      const a = await leadsAccount(sub_account_id);
      const sub = a.scope.subAccountId;
      const leads = await ctx.as((tx) => listSocialLeads(tx, sub, { formId: form_id ?? null, contactId: contact_id ?? null, limit }));
      return {
        leads: leads.map((l) => ({ id: l.id, contactId: l.contactId, formId: l.formId, formName: l.formName, adName: l.adName, campaignName: l.campaignName, page: l.page, answers: l.fields, submittedAt: l.submittedAt.toISOString() })),
        url: `${ctx.origin}/s/${sub}/contacts`,
      };
    },
    { readOnly: true },
  );
}
