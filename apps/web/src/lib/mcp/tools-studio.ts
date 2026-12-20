import "server-only";
import {
  approveImages,
  camInputsPatch,
  cancelJob,
  canManage,
  contentToText,
  createReviewLink,
  createStudioItem,
  deleteStudioItem,
  listStudioItems,
  listStudioVersions,
  restoreStudioVersion,
  reviewComment,
  reviewEditCopy,
  revokeReviewLink,
  textToContent,
  updateStudioItem,
  createNurtureAutomations,
  NURTURE_FLOWS,
  enqueueJob,
  getCamInputs,
  getJob,
  getStudioItem,
  isImageKind,
  isStuckJob,
  JOB_KIND_LABELS,
  listJobs,
  mediaPublicUrl,
  missingInputs,
  patchCamInputs,
  redoImages,
  retryJob,
  reviewDecide,
  reviseJob,
  sendForReview,
  UserFacingError,
  visibleModules,
  type ImageItem,
  type JobKind,
} from "@asr/core";
import { z } from "zod";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

const KINDS = ["sales_copy", "ad_copy", "nurture", "page_build", "mockups", "lms_banners", "image_ads"] as const satisfies readonly JobKind[];
const LIVE = new Set(["queued", "running", "revising"]);
const funnelArg = { funnel_id: z.uuid().optional().describe("The CAM funnel (project) the work is for; page builds and images need one") };
const imageKeys = z.array(z.string().min(1).max(80)).min(1).max(60).describe("Image keys from get_generator_job (e.g. module_box:1, ad:2:4x5)");

/**
 * Project Studio's CAM generators (docs/AI-GENERATORS.md): the same steps as the Studio page, as the signed-in person.
 * The database checks `project_studio.generate` and the account's AI budget; runs are paid with the account's own AI keys.
 */
export function studioTools(tool: ToolFn, ctx: McpCtx) {
  const studio = async (subAccountId?: string) => {
    const a = await ctx.account(subAccountId);
    if (!visibleModules(a.level, a.modules).some((m) => m.key === "project_studio")) throw new UserFacingError("Project Studio isn't turned on for you in this client account.");
    return a;
  };
  /** The job must be in this client account (the database also checks the person may generate there). */
  const ownJob = async (subAccountId: string | undefined, jobId: string) => {
    const a = await studio(subAccountId);
    if (!(await ctx.as((tx) => getJob(tx, a.scope.subAccountId, jobId)))) throw new UserFacingError("No generator job with that id in this client account.");
    return a;
  };
  const jobUrl = (sub: string, id: string) => `${ctx.origin}/s/${sub}/project-studio/jobs/${id}`;
  const summary = (sub: string, j: { id: string; kind: string; status: string; attempts: number; updatedAt: Date; costUsd: string; funnelId: string | null; error: string | null; createdAt: Date }) => ({
    id: j.id,
    kind: j.kind,
    label: JOB_KIND_LABELS[j.kind as JobKind] ?? j.kind,
    status: j.status,
    /** Used all its attempts: retry_generator_job puts it back in the queue. */
    stuck: isStuckJob(j),
    done: !LIVE.has(j.status) || isStuckJob(j),
    costUsd: Number(j.costUsd),
    funnelId: j.funnelId,
    error: j.error,
    createdAt: iso(j.createdAt),
    url: jobUrl(sub, j.id),
  });

  tool(
    "get_cam_inputs",
    "The CAM inputs (course facts the generators use: course and UM name, price, modules, bonuses, story, credentials, testimonials, brand, logo) for a funnel, and what each generator still needs.",
    { ...subArg, ...funnelArg },
    async ({ sub_account_id, funnel_id }) => {
      const a = await studio(sub_account_id);
      const { inputs } = await ctx.as((tx) => getCamInputs(tx, a.scope.subAccountId, funnel_id ?? null));
      return { inputs, missing: Object.fromEntries(KINDS.map((k) => [k, missingInputs(k, inputs)])) };
    },
    { readOnly: true },
  );

  tool(
    "save_cam_inputs",
    "Update the CAM inputs for a funnel. Only the fields you pass change. Use only facts from the user or their documents: the generators never invent modules, prices, testimonials or results.",
    { ...subArg, ...funnelArg, inputs: camInputsPatch.describe("Fields to change") },
    async ({ sub_account_id, funnel_id, inputs }) => {
      const a = await studio(sub_account_id);
      const next = await ctx.as((tx) => patchCamInputs(tx, a.scope, funnel_id ?? null, inputs));
      return { saved: true, missing: Object.fromEntries(KINDS.map((k) => [k, missingInputs(k, next)])) };
    },
  );

  tool(
    "start_generator",
    "Start a CAM generator from the saved CAM inputs: sales_copy, ad_copy (image ad copy), nurture (nurture sequences: recovery and buyer emails, assessment unlock, call booking, WhatsApp group posts), page_build (sales + thank-you draft pages; needs approved sales copy), mockups, lms_banners (needs mockups), image_ads (needs approved ad copy). It runs in the background and costs money on the account's AI keys: confirm with the user first. Poll get_generator_job until done.",
    { ...subArg, ...funnelArg, kind: z.enum(KINDS), batch: z.boolean().default(false).describe("Images only: OpenAI Batch, about half the price, results within 24 hours") },
    async ({ sub_account_id, funnel_id, kind, batch }) => {
      const a = await studio(sub_account_id);
      const sub = a.scope.subAccountId;
      const id = await ctx.as(async (tx) => enqueueJob(tx, sub, { kind, funnelId: funnel_id ?? null, inputs: (await getCamInputs(tx, sub, funnel_id ?? null)).inputs, batch }));
      return { jobId: id, status: "queued", url: jobUrl(sub, id), next: "Call get_generator_job in a minute or two to see progress." };
    },
  );

  tool(
    "list_generator_jobs",
    "Recent generator runs in this client account (newest first, up to 50) with status and cost.",
    { ...subArg, ...funnelArg },
    async ({ sub_account_id, funnel_id }) => {
      const a = await studio(sub_account_id);
      const jobs = await ctx.as((tx) => listJobs(tx, a.scope.subAccountId));
      return jobs.filter((j) => !funnel_id || j.funnelId === funnel_id).map((j) => summary(a.scope.subAccountId, j));
    },
    { readOnly: true },
  );

  tool(
    "get_generator_job",
    "A generator run: status and current step, cost, playbook score, and its outputs: the copy document (title and content), the draft sales and thank-you page ids, or each image with its key, status, problems found and link.",
    { ...subArg, job_id: z.uuid() },
    async ({ sub_account_id, job_id }) => {
      const a = await studio(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const job = await getJob(tx, sub, job_id);
        if (!job) throw new UserFacingError("No generator job with that id in this client account.");
        const state = job.state as { step?: string; items?: ImageItem[]; batches?: unknown[]; batchNote?: string };
        const out = job.output as { itemId?: string; score?: number; weakSections?: string[]; notes?: string; salesPageId?: string; thankYouPageId?: string };
        const doc = out.itemId ? await getStudioItem(tx, sub, out.itemId) : null;
        return {
          ...summary(sub, job),
          step: LIVE.has(job.status) ? (state.step ?? null) : null,
          feedback: job.feedback,
          score: out.score ?? null,
          weakSections: out.weakSections ?? [],
          scoreNotes: out.notes ?? null,
          document: doc ? { id: doc.item.id, title: doc.item.title, content: doc.item.content, review: doc.current?.status ?? null, url: `${ctx.origin}/s/${sub}/project-studio/${doc.item.id}` } : null,
          pages: out.salesPageId
            ? { salesPageId: out.salesPageId, thankYouPageId: out.thankYouPageId ?? null, salesPageUrl: `${ctx.origin}/s/${sub}/pages/${out.salesPageId}` }
            : null,
          images: isImageKind(job.kind)
            ? (state.items ?? []).map((i) => ({ key: i.key, label: i.label, title: i.title, status: i.status, highQuality: !!i.hq, issues: i.issues, size: `${i.w}x${i.h}`, url: i.path ? mediaPublicUrl(i.path) : null }))
            : null,
          waitingForBatch: !!state.batches?.length,
          batchNote: state.batchNote ?? null,
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "revise_generator_job",
    "Ask a finished copy or page-build run for a revision with your feedback (what to change). Runs again in the background and costs money on the account's AI keys.",
    { ...subArg, job_id: z.uuid(), feedback: z.string().trim().min(3).max(4000) },
    async ({ sub_account_id, job_id, feedback }) => {
      const a = await ownJob(sub_account_id, job_id);
      await ctx.as((tx) => reviseJob(tx, job_id, feedback));
      return { ok: true, url: jobUrl(a.scope.subAccountId, job_id) };
    },
  );

  tool(
    "redo_generator_images",
    "Remake some images of an image run, with an optional note (images you don't name are kept). Costs money on the account's AI keys.",
    { ...subArg, job_id: z.uuid(), keys: imageKeys, feedback: z.string().trim().max(2000).default("") },
    async ({ sub_account_id, job_id, keys, feedback }) => {
      const a = await ownJob(sub_account_id, job_id);
      await ctx.as((tx) => redoImages(tx, job_id, keys, feedback));
      return { ok: true, url: jobUrl(a.scope.subAccountId, job_id) };
    },
  );

  tool(
    "approve_generator_images",
    "Approve images: each is re-made at high quality and replaces its file in the Library. Costs money on the account's AI keys.",
    { ...subArg, job_id: z.uuid(), keys: imageKeys },
    async ({ sub_account_id, job_id, keys }) => {
      const a = await ownJob(sub_account_id, job_id);
      await ctx.as((tx) => approveImages(tx, job_id, keys));
      return { ok: true, url: jobUrl(a.scope.subAccountId, job_id) };
    },
  );

  tool(
    "cancel_generator_job",
    "Stop a generator run that is queued or running (what it already made is kept).",
    { ...subArg, job_id: z.uuid() },
    async ({ sub_account_id, job_id }) => {
      await ownJob(sub_account_id, job_id);
      await ctx.as((tx) => cancelJob(tx, job_id));
      return { ok: true };
    },
    { destructive: true },
  );
  tool(
    "retry_generator_job",
    "Put a stuck generator run (stuck: true in get_generator_job, it used all its attempts) back in the queue. It carries on from where it stopped; images and copy it already made are kept.",
    { ...subArg, job_id: z.uuid() },
    async ({ sub_account_id, job_id }) => {
      const a = await ownJob(sub_account_id, job_id);
      await ctx.as((tx) => retryJob(tx, job_id));
      return { ok: true, url: jobUrl(a.scope.subAccountId, job_id) };
    },
  );

  tool(
    "send_document_for_review",
    "Send a Project Studio document (e.g. the image ad copy or sales copy a generator wrote: get_generator_job gives document.id) for review. The image ad generator and page builds use the approved version.",
    { ...subArg, item_id: z.uuid(), message: z.string().trim().max(2000).optional() },
    async ({ sub_account_id, item_id, message }) => {
      const a = await studio(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        if (!(await getStudioItem(tx, sub, item_id))) throw new UserFacingError("No Project Studio document with that id in this client account.");
        const reviewId = await sendForReview(tx, item_id, message);
        return { ok: true, review_id: reviewId, url: `${ctx.origin}/s/${sub}/project-studio/${item_id}` };
      });
    },
  );

  tool(
    "review_document",
    "Approve a Project Studio document that is in review, or ask for changes with a note. Approving makes it the version generators use (e.g. image ads read the approved ad copy). Needs the review permission in this client account.",
    { ...subArg, item_id: z.uuid(), decision: z.enum(["approved", "changes_requested"]), note: z.string().trim().max(2000).optional() },
    async ({ sub_account_id, item_id, decision, note }) => {
      const a = await studio(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const doc = await getStudioItem(tx, sub, item_id);
        if (!doc) throw new UserFacingError("No Project Studio document with that id in this client account.");
        if (doc.current?.status !== "in_review") throw new UserFacingError("This document isn't in review. Send it for review first (send_document_for_review).");
        await reviewDecide(tx, doc.current.id, decision, note);
        return { ok: true, decision, url: `${ctx.origin}/s/${sub}/project-studio/${item_id}` };
      });
    },
  );

  tool(
    "create_nurture_automations",
    "Turn a nurture sequences document (the output of a finished `nurture` generator: get_generator_job gives its itemId) into DRAFT automations that stay off: recovery emails (from the opt-in form, every 3 days, stop when they pay), buyer emails (from the payment, Days 1 to 45), the assessment unlock sequence (when they finish the unlock module, stop when they book) and the call-booking sequence (confirmation, then 24 hours, 1 hour and 5 minutes before the call). Missing link custom values are created empty. Admins with Automations only. Nothing is sent until someone turns them on.",
    {
      ...subArg,
      item_id: z.uuid().describe("The nurture sequences document (Project Studio item)"),
      flows: z.array(z.enum(NURTURE_FLOWS)).min(1).optional().describe("Which sequences (default all four)"),
      form_ids: z.array(z.uuid()).max(20).optional().describe("Opt-in form(s) that start the recovery emails; none = any form"),
      product_id: z.uuid().optional().describe("The course product whose payment starts the buyer emails; none = any payment"),
      course_id: z.uuid().optional().describe("The course whose module unlocks the assessment call; none = any course"),
      unlock_module: z.number().int().min(1).max(30).optional().describe("The module number that unlocks the call (default 3)"),
      calendar_id: z.uuid().optional().describe("The assessment-call calendar; none = any calendar"),
      whatsapp: z.enum(["qr", "api", "off"]).optional().describe("How the unlock and call-booking WhatsApp messages go: qr (linked WhatsApp, default), api (Cloud API free text) or off"),
    },
    async ({ sub_account_id, item_id, flows, form_ids, product_id, course_id, unlock_module, calendar_id, whatsapp }) => {
      const a = await studio(sub_account_id);
      if (!canManage(a.level) || !visibleModules(a.level, a.modules).some((m) => m.key === "automations")) throw new UserFacingError("Only admins with Automations can create automations in this client account.");
      const r = await ctx.as((tx) =>
        createNurtureAutomations(tx, a.scope, item_id, { flows, formIds: form_ids, productId: product_id, courseId: course_id, unlockModule: unlock_module, calendarId: calendar_id, whatsapp }),
      );
      return {
        workflows: r.workflows.map((w) => ({ ...w, status: "draft", url: `${ctx.origin}/s/${a.scope.subAccountId}/automations/${w.id}` })),
        createdCustomValues: r.createdValues,
        next: "They're off. Check each automation, fill in the link custom values, then turn them on.",
      };
    },
  );

  // ── Project Studio documents (drafts, reviews, guest links, versions) ──
  const docUrl = (sub: string, id: string) => `${ctx.origin}/s/${sub}/project-studio/${id}`;
  /** The document must be in this client account. */
  const ownDoc = async (subAccountId: string | undefined, itemId: string) => {
    const a = await studio(subAccountId);
    const doc = await ctx.as((tx) => getStudioItem(tx, a.scope.subAccountId, itemId));
    if (!doc) throw new UserFacingError("No Project Studio document with that id in this client account.");
    return { a, sub: a.scope.subAccountId, doc };
  };
  const inReview = (doc: NonNullable<Awaited<ReturnType<typeof getStudioItem>>>) => {
    if (doc.current?.status !== "in_review") throw new UserFacingError("This document isn't in review. Send it for review first (send_document_for_review).");
    return doc.current;
  };
  const textArg = z.string().max(200_000).describe("Plain text; a blank line starts a new paragraph, and a line that's only an image link (png, jpg, webp, gif) becomes an image");

  tool(
    "list_studio_documents",
    "Project Studio's documents in this client account (drafts, copy the generators wrote, imported documents), newest first, with their status.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await studio(sub_account_id);
      const sub = a.scope.subAccountId;
      return (await ctx.as((tx) => listStudioItems(tx, sub))).map((i) => ({ id: i.id, title: i.title, status: i.status, type: i.itemType, approved: !!i.approvedReviewId, updatedAt: iso(i.updatedAt), url: docUrl(sub, i.id) }));
    },
    { readOnly: true },
  );

  tool(
    "get_studio_document",
    "A Project Studio document: its title and text, the current review (status, message, the frozen copy under review) with its comments, its guest review links (never the link itself; make a new one with create_studio_review_link) and its saved versions.",
    { ...subArg, item_id: z.uuid() },
    async ({ sub_account_id, item_id }) => {
      const { sub, doc } = await ownDoc(sub_account_id, item_id);
      const versions = await ctx.as((tx) => listStudioVersions(tx, item_id));
      const c = doc.current;
      return {
        id: doc.item.id,
        title: doc.item.title,
        status: doc.item.status,
        text: contentToText(doc.item.content),
        review: c ? { id: c.id, status: c.status, message: c.message, text: contentToText(c.content), sentAt: iso(c.createdAt) } : null,
        comments: doc.comments.map((x) => ({ id: x.id, kind: x.kind, body: x.body, author: x.author, at: iso(x.at), quote: x.anchor && "quote" in x.anchor ? x.anchor.quote : null })),
        reviewLinks: doc.links.map((l) => ({ id: l.id, expiresAt: iso(l.expiresAt), revoked: !!l.revokedAt, lastUsedAt: iso(l.lastUsedAt), hasPassword: l.hasPassword, olderVersion: l.older })),
        versions: versions.map((v) => ({ version: v.version, title: v.title, savedAt: iso(v.created_at), author: v.author })),
        url: docUrl(sub, item_id),
      };
    },
    { readOnly: true },
  );

  tool(
    "create_studio_document",
    "Create a Project Studio draft document with a title and, optionally, its text.",
    { ...subArg, title: z.string().trim().min(1).max(200), text: textArg.optional() },
    async ({ sub_account_id, title, text }) => {
      const a = await studio(sub_account_id);
      const sub = a.scope.subAccountId;
      const id = await ctx.as(async (tx) => {
        const id = await createStudioItem(tx, a.scope, title);
        if (text?.trim()) await updateStudioItem(tx, id, { title, content: textToContent(text) });
        return id;
      });
      return { id, url: docUrl(sub, id) };
    },
  );

  tool(
    "update_studio_document",
    "Change a Project Studio document's title and/or replace its text (the earlier version is kept: get_studio_document versions). Only what you pass changes.",
    { ...subArg, item_id: z.uuid(), title: z.string().trim().min(1).max(200).optional(), text: textArg.optional() },
    async ({ sub_account_id, item_id, title, text }) => {
      if (title === undefined && text === undefined) throw new UserFacingError("Pass a new title or text.");
      const { sub, doc } = await ownDoc(sub_account_id, item_id);
      await ctx.as((tx) => updateStudioItem(tx, item_id, { title: title ?? doc.item.title, content: text === undefined ? doc.item.content : textToContent(text) }));
      return { ok: true, url: docUrl(sub, item_id) };
    },
  );

  tool(
    "delete_studio_document",
    "Delete a Project Studio document for good, with its versions. Its review links stop working first. Ask the user first.",
    { ...subArg, item_id: z.uuid() },
    async ({ sub_account_id, item_id }) => {
      const { sub } = await ownDoc(sub_account_id, item_id);
      await ctx.as((tx) => deleteStudioItem(tx, sub, item_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "restore_studio_version",
    "Bring back an earlier version of a Project Studio document (version from get_studio_document). The current text is kept as a version too.",
    { ...subArg, item_id: z.uuid(), version: z.number().int().min(1) },
    async ({ sub_account_id, item_id, version }) => {
      const { sub } = await ownDoc(sub_account_id, item_id);
      await ctx.as((tx) => restoreStudioVersion(tx, item_id, version));
      return { ok: true, url: docUrl(sub, item_id) };
    },
  );

  tool(
    "comment_on_studio_review",
    "Add a general comment to a Project Studio document that is in review (comments on a highlighted passage or an image area are added in the app).",
    { ...subArg, item_id: z.uuid(), comment: z.string().trim().min(1).max(5000) },
    async ({ sub_account_id, item_id, comment }) => {
      const { sub, doc } = await ownDoc(sub_account_id, item_id);
      const id = await ctx.as((tx) => reviewComment(tx, inReview(doc).id, comment, null));
      return { id, url: docUrl(sub, item_id) };
    },
  );

  tool(
    "edit_studio_review_copy",
    "Edit the copy of a Project Studio document while it's in review (replaces the text under review; reviewers see the change).",
    { ...subArg, item_id: z.uuid(), text: textArg },
    async ({ sub_account_id, item_id, text }) => {
      const { sub, doc } = await ownDoc(sub_account_id, item_id);
      await ctx.as((tx) => reviewEditCopy(tx, inReview(doc).id, textToContent(text)));
      return { ok: true, url: docUrl(sub, item_id) };
    },
  );

  tool(
    "create_studio_review_link",
    "Make a guest review link for a Project Studio document in review: anyone with the link can read it, comment and approve or ask for changes without signing in, for 14 days. Links with a password are made in the app. Share it only with the people the user names.",
    { ...subArg, item_id: z.uuid() },
    async ({ sub_account_id, item_id }) => {
      const { sub, doc } = await ownDoc(sub_account_id, item_id);
      const token = await ctx.as((tx) => createReviewLink(tx, inReview(doc).id, {}));
      return { guestUrl: `${ctx.origin}/review/${token}`, expiresInDays: 14, url: docUrl(sub, item_id) };
    },
  );

  tool(
    "revoke_studio_review_link",
    "Turn off a guest review link of a Project Studio document (link_id from get_studio_document reviewLinks). Anyone using it loses access at once.",
    { ...subArg, item_id: z.uuid(), link_id: z.uuid() },
    async ({ sub_account_id, item_id, link_id }) => {
      const { sub, doc } = await ownDoc(sub_account_id, item_id);
      if (!doc.links.some((l) => l.id === link_id)) throw new UserFacingError("No review link with that id on this document.");
      await ctx.as((tx) => revokeReviewLink(tx, link_id));
      return { revoked: true, url: docUrl(sub, item_id) };
    },
    { destructive: true },
  );
}
