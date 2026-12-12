import { aiJobs, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { decryptSecret } from "../ai";
import { UserFacingError } from "../errors";
import { aiPageSchema, POPUP_HREF, type PageContent } from "../page-schema";
import { guarded } from "../permissions";
import { withIds } from "../pages";
import {
  ACCEPT_SCORE,
  AD_SHAPE,
  adCopySchema,
  adCopyToContent,
  adInvariants,
  camInputsPatch,
  camInputsSchema,
  factsBlock,
  jsonInstruction,
  MAX_REWRITES,
  missingInputs,
  noEmDashes,
  RUBRIC_SHAPE,
  rubricSchema,
  SALES_SHAPE,
  salesCopySchema,
  salesCopyToContent,
  salesInvariants,
  VOICE,
  type CamInputs,
  type SalesCopy,
} from "./cam";
import { pickRoute, type GenProvider, type JobType } from "./catalog";
import { assembleNurture, NURTURE_PART_LABELS, NURTURE_PARTS, NURTURE_SHAPES, nurturePartPrompt, nurturePartSchemas, nurtureToContent, revisePartsSchema, type NurturePart } from "./nurture";
import { ImageJobStop, isImageKind, MEDIA_FOLDER_LABELS, mediaPublicUrl, openAiBatchClient, runImageJob, serverMediaStorage, sizeFor, type BatchClient, type FunnelAsset, type ImageItem, type ImageKind, type MediaStorage } from "./images";
import { generateImage, generateText, type ImageRequest, type ImageResult, type TextRequest, type TextResult, type Usage } from "./providers";
import { loadOpenAI } from "../lazy-modules";
import { mediaFileUrl } from "../file-storage";
import { descNullsLast } from "../sql-order";

export type JobKind = "sales_copy" | "ad_copy" | "page_build" | "nurture" | ImageKind;
export const JOB_KIND_LABELS: Record<JobKind, string> = {
  sales_copy: "Sales page copy",
  ad_copy: "Image ad copy",
  page_build: "Sales + thank-you pages",
  nurture: "Nurture sequences",
  mockups: "Product mockups",
  lms_banners: "LMS banners",
  image_ads: "Meta image ads",
};

// ── Signed in ─────────────────────────────────────────────────────────────────────────────
/** Starts a generator. Missing required inputs stop it here with a checklist (nothing is invented). */
export async function enqueueJob(tx: UserTx, subAccountId: string, input: { kind: JobKind; funnelId?: string | null; itemId?: string | null; inputs: z.input<typeof camInputsSchema>; batch?: boolean }) {
  const inputs = camInputsSchema.parse(input.inputs);
  const missing = missingInputs(input.kind, inputs);
  if (missing.length) throw new UserFacingError(`Fill these in first: ${missing.join(", ")}.`);
  const payload = isImageKind(input.kind) ? { ...inputs, batch: !!input.batch } : inputs;
  try {
    return await guarded(async () =>
      (await tx.execute<{ id: string }>(sql`select app.enqueue_ai_job(${subAccountId}::uuid, ${input.kind}, ${input.funnelId ?? null}::uuid, ${input.itemId ?? null}::uuid, ${JSON.stringify(payload)}::jsonb) as id`))[0]!.id,
    );
  } catch (error) {
    // The database only says "not allowed": name the permission and where it's turned on.
    if (error instanceof UserFacingError && error.message === NO_PERMISSION) throw new UserFacingError(GENERATE_OFF);
    throw error;
  }
}
const NO_PERMISSION = "You don't have permission to do that.";
/** Shown when app.enqueue_ai_job refuses: "Generate with AI" (project_studio.generate) is off for this person or agency. */
export const GENERATE_OFF =
  'Generate with AI (project_studio.generate) is off for you in this client account. It\'s a super-admin-only permission: the platform owner turns it on for the agency in Agency → Roles, then the agency owner gives it to the roles that should use it.';
/** Redo some images with an optional note (accepted images stay). */
export const redoImages = (tx: UserTx, jobId: string, keys: string[], feedback: string) =>
  guarded(async () => void (await tx.execute(sql`select app.redo_ai_images(${jobId}::uuid, ${feedback}, ${`{${keys.map((k) => `"${k.replace(/["\\]/g, "")}"`).join(",")}}`}::text[])`)));
/** Approve images: they are re-rendered at high quality and replace the library file (the draft is kept). */
export const approveImages = (tx: UserTx, jobId: string, keys: string[]) =>
  guarded(async () => void (await tx.execute(sql`select app.approve_ai_images(${jobId}::uuid, ${`{${keys.map((k) => `"${k.replace(/["\\]/g, "")}"`).join(",")}}`}::text[])`)));
export const reviseJob = (tx: UserTx, jobId: string, feedback: string) => guarded(async () => void (await tx.execute(sql`select app.revise_ai_job(${jobId}::uuid, ${feedback})`)));
export const cancelJob = (tx: UserTx, jobId: string) => guarded(async () => void (await tx.execute(sql`select app.cancel_ai_job(${jobId}::uuid)`)));
/** A job is stuck when it used all its attempts (runs that crashed) and isn't finished: Retry puts it back in the queue. */
export const MAX_JOB_ATTEMPTS = 8;
export const isStuckJob = (j: { status: string; attempts: number; updatedAt: Date | string }) =>
  j.attempts >= MAX_JOB_ATTEMPTS && (j.status === "queued" || j.status === "revising" || (j.status === "running" && Date.now() - new Date(j.updatedAt).getTime() > 15 * 60_000));
export const retryJob = (tx: UserTx, jobId: string) => guarded(async () => void (await tx.execute(sql`select app.retry_ai_job(${jobId}::uuid)`)));
export async function listJobs(tx: UserTx, subAccountId: string) {
  return tx
    .select({ id: aiJobs.id, kind: aiJobs.kind, status: aiJobs.status, attempts: aiJobs.attempts, updatedAt: aiJobs.updatedAt, costUsd: aiJobs.costUsd, itemId: aiJobs.itemId, funnelId: aiJobs.funnelId, error: aiJobs.error, createdAt: aiJobs.createdAt, output: aiJobs.output })
    .from(aiJobs)
    .where(eq(aiJobs.subAccountId, subAccountId))
    .orderBy(descNullsLast(aiJobs.createdAt))
    .limit(50);
}
export async function getJob(tx: UserTx, subAccountId: string, jobId: string) {
  const [j] = await tx.select().from(aiJobs).where(and(eq(aiJobs.subAccountId, subAccountId), eq(aiJobs.id, jobId)));
  return j ?? null;
}

// ── The runner (trusted, app_service) ───────────────────────────────────────────────────
type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Skill = { slug: string; version: number; prompt: string; references: { path: string; content: string }[]; storage_prefix?: string | null };
type Ctx = {
  job: { id: string; kind: JobKind; agency_id: string; sub_account_id: string; input: Record<string, unknown>; state: Record<string, unknown>; feedback: string | null; funnel_id: string | null };
  account_name: string;
  skill: Skill | null;
  dependencies: Skill[];
  keys: Record<string, string>;
  routing: Record<string, { provider: GenProvider; model: string }>;
  funnel: { id: string; name: string; type: string; settings: Record<string, unknown>; assets: { forms?: Record<string, string> }; steps: { key: string; kind: string; page_id: string | null }[] } | null;
};
export type RunnerDeps = {
  text?: (req: TextRequest) => Promise<TextResult>;
  image?: (req: ImageRequest) => Promise<ImageResult>;
  /** Media storage with the server key (images). */
  storage?: MediaStorage;
  /** OpenAI Batch for "Batch, cheaper, later" image sets. */
  batch?: (apiKey: string) => BatchClient;
  env?: Record<string, string | undefined>;
  /** Called when a call pushes the account past 80% of its cap (first time this month). */
  onBudgetWarning?: (info: { subAccountId: string; recipients: string[]; spend: number; cap: number }) => Promise<void>;
  /** Stop starting new steps after this time (ms since epoch). */
  deadline?: number;
};

class StopJob extends Error {}
const STOP = (e: unknown) => e instanceof UserFacingError || e instanceof StopJob || e instanceof ImageJobStop;

/** Claims jobs and runs their steps (one model call per step, progress saved after each) until done or the deadline. */
export async function runAiJobs(run: Run, deps: RunnerDeps = {}) {
  const deadline = deps.deadline ?? Date.now() + 240_000;
  const done = { claimed: 0, finished: 0, failed: 0, paused: 0 };
  // Jobs this run paused at the deadline wait for the next run (a full time budget) instead of being claimed again
  // straight away; a pause also doesn't count as an attempt (app.ai_job_requeue).
  const paused: string[] = [];
  // Leave time for at least one step: don't claim a job in the last minute.
  while (Date.now() < deadline - 60_000) {
    const skip = `{${paused.join(",")}}`;
    const claimed = await run((tx) => tx.execute<{ id: string }>(sql`select id from app.ai_jobs_claim(2, ${skip}::uuid[])`));
    if (!claimed.length) break;
    done.claimed += claimed.length;
    for (const { id } of claimed) {
      const r = await runJob(run, id, deps, deadline).catch(async (error) => {
        const message = STOP(error) ? (error as Error).message : "The generator hit an error. Try again, or revise.";
        if (!STOP(error)) console.error("ai job failed", id, error);
        await run((tx) => tx.execute(sql`select app.ai_job_finish(${id}::uuid, 'failed', null, ${message})`));
        return "failed" as const;
      });
      if (r === "failed") done.failed++;
      else if (r === "finished") done.finished++;
      else (done.paused++, paused.push(id));
    }
  }
  return done;
}

async function runJob(run: Run, jobId: string, deps: RunnerDeps, deadline: number): Promise<"finished" | "paused" | "failed"> {
  const ctx = (await run((tx) => tx.execute<{ c: Ctx }>(sql`select app.ai_job_context(${jobId}::uuid) as c`)))[0]!.c;
  if (!ctx.skill) throw new StopJob("This job's skill was removed. Start it again.");
  const state = { ...ctx.job.state } as Record<string, unknown>;
  const save = () => run((tx) => tx.execute(sql`select app.ai_job_progress(${jobId}::uuid, ${JSON.stringify(state)}::jsonb)`));
  const inputs = camInputsSchema.parse(ctx.job.input);
  const call = (jobType: JobType, req: Omit<TextRequest, "provider" | "model" | "apiKey">) => callModel(run, ctx, deps, jobType, req);

  if (isImageKind(ctx.job.kind)) {
    const r = await runImages(run, ctx, deps, deadline, state, save, inputs);
    if (r === "paused") await run((tx) => tx.execute(sql`select app.ai_job_requeue(${jobId}::uuid)`));
    return r === "finished" ? "finished" : "paused";
  }
  if (ctx.job.kind === "nurture") return runNurture(run, ctx, call, deadline, state, save, inputs);
  if (state.mode === "revise" && !state.revising) {
    state.revising = true;
    state.step = ctx.job.kind === "page_build" ? "sales" : "rewrite";
    state.rewrites = 0;
  }
  const kind = ctx.job.kind;
  while (Date.now() < deadline) {
    if ((ctx as { blocked?: boolean }).blocked) throw new StopJob("This account reached its monthly AI budget. Ask the agency owner to raise the cap, then revise to continue.");
    const step = (state.step as string | undefined) ?? (kind === "page_build" ? "sales" : "draft");
    if (kind === "sales_copy" || kind === "ad_copy") {
      const isSales = kind === "sales_copy";
      const shape = isSales ? SALES_SHAPE : AD_SHAPE;
      const schema = (isSales ? salesCopySchema : adCopySchema) as z.ZodType<Record<string, unknown>>;
      const rules = isSales ? salesInvariants : adInvariants;
      if (step === "draft") {
        const out = await callJson(call, "copy", schema, {
          prompt: `${factsBlock(inputs)}\n\n${rules}\n\n${isSales ? "Write the sales page." : `Write ${inputs.conceptCount} image ad concepts.`}\n\n${jsonInstruction(shape)}`,
        });
        Object.assign(state, { draft: noEmDashes(out), step: "score" });
      } else if (step === "score") {
        const r = await callJson(call, "copy", rubricSchema, {
          prompt: `Score this ${isSales ? "sales page" : "ad copy set"} against the playbook's hard gates and rubric.\n\n${rules}\n\nCOPY:\n${JSON.stringify(state.draft)}\n\n${jsonInstruction(RUBRIC_SHAPE)}`,
        });
        state.score = r.score;
        state.weak = r.weakSections;
        state.notes = r.notes;
        state.step = r.score >= ACCEPT_SCORE || Number(state.rewrites ?? 0) >= MAX_REWRITES ? "save" : "rewrite";
      } else if (step === "rewrite") {
        const feedback = state.revising && ctx.job.feedback ? `\n\nThe client's feedback (apply it): ${ctx.job.feedback}` : "";
        const out = await callJson(call, "copy", schema, {
          prompt: `${factsBlock(inputs)}\n\n${rules}\n\nRewrite this copy. Fix the weak parts (${(state.weak as string[] | undefined)?.join(", ") || "as noted"}): ${state.notes ?? ""}${feedback}\nKeep what already works.\n\nCURRENT COPY:\n${JSON.stringify(state.draft)}\n\n${jsonInstruction(shape)}`,
        });
        Object.assign(state, { draft: noEmDashes(out), step: "score", rewrites: Number(state.rewrites ?? 0) + 1 });
      } else {
        const data = state.draft as Record<string, unknown>;
        const content = isSales ? salesCopyToContent(data as SalesCopy) : adCopyToContent(data as z.infer<typeof adCopySchema>);
        const title = isSales ? `Sales page copy: ${inputs.courseName}` : `Image ad copy: ${inputs.courseName}`;
        const itemId = (await run((tx) => tx.execute<{ id: string }>(sql`select app.ai_job_save_doc(${jobId}::uuid, ${isSales ? "sales_page_copy" : "ad_copy"}, ${title}, ${JSON.stringify(content)}::jsonb, ${JSON.stringify(data)}::jsonb) as id`)))[0]!.id;
        const output = { itemId, score: state.score, weakSections: (state.score as number) >= ACCEPT_SCORE ? [] : state.weak, notes: state.notes };
        Object.assign(state, { step: undefined, revising: false, mode: "done" });
        await save();
        await run((tx) => tx.execute(sql`select app.ai_job_finish(${jobId}::uuid, 'needs_review', ${JSON.stringify(output)}::jsonb, null)`));
        return "finished";
      }
    } else {
      // Page build: reads only the APPROVED sales copy; writes only draft pages.
      if (!ctx.funnel) throw new StopJob("This job's funnel was removed.");
      const approved = (await run((tx) => tx.execute<{ d: { title: string; data: SalesCopy | null; content: unknown } | null }>(sql`select app.ai_job_approved_doc(${jobId}::uuid, 'sales_page_copy') as d`)))[0]!.d;
      if (!approved?.data) throw new StopJob("Approve the sales page copy for this funnel first.");
      const formId = ctx.funnel.assets?.forms?.optin ?? null;
      const library = await funnelAssets(run, jobId);
      const images = library.length
        ? `\n\nImages from the media library (use these exact URLs in hero, image, features and testimonial sections; never invent other image URLs):\n${library.map((a) => `- ${a.role ?? MEDIA_FOLDER_LABELS[a.folder as keyof typeof MEDIA_FOLDER_LABELS] ?? a.folder}: ${a.name}: ${a.storage === "r2" ? mediaFileUrl(a) : ((deps.storage ?? null)?.publicUrl(a.path) ?? mediaPublicUrl(a.path))}`).join("\n")}`
        : "";
      const feedback = state.revising && ctx.job.feedback ? `\n\nApply this feedback: ${ctx.job.feedback}` : "";
      if (step === "sales") {
        const page = await callJson(call, "page_build", aiPageSchema, {
          prompt: `Build the SALES page from this approved copy, using our section types only (hero, video, features, stats, testimonials, pricing, faq, text, image, cta, countdown). Structure and behaviour follow the skill's template; copy, colours and images change per client. One offer, one action: every button goes to the popup form. Brand colours: ${inputs.brandColors.join(", ") || "use the agency default"}. Logo: ${inputs.logoUrl || "none"}. VSL (unlisted YouTube, use a video section): ${inputs.vslUrl || "none"}. Coach photos: ${inputs.coachPhotoUrls.join(", ") || "none"}.${images}${feedback}\n\nAPPROVED COPY:\n${JSON.stringify(approved.data)}\n\n${jsonInstruction("our page JSON: {title, theme: {primaryColor, style, font}, seo: {title, description}, sections: [...]}")}`,
          maxTokens: 32000,
        });
        const content = toDraftPage(page, { popupFormId: formId, popupHeading: `Get ${inputs.courseName || "the course"} for ${inputs.price}`, everyCtaToPopup: true });
        state.salesPage = (await run((tx) => tx.execute<{ id: string }>(sql`select app.ai_job_write_page(${jobId}::uuid, 'sales', ${page.title}, ${JSON.stringify(content)}::jsonb) as id`)))[0]!.id;
        state.step = "thank_you";
      } else if (step === "thank_you") {
        const page = await callJson(call, "page_build", aiPageSchema, {
          prompt: `Build the THANK-YOU (welcome) page for buyers of "${inputs.courseName}": a short welcome, a button to join the WhatsApp group (${inputs.whatsappGroupLink || "{{funnel.whatsapp_group_link}}"}), a button to log in to the course (${inputs.lmsLoginLink || "[course login link]"}), what happens next, and a tall recap of everything they got (value stack from the copy).${feedback}\n\nAPPROVED COPY:\n${JSON.stringify({ valueStack: approved.data.valueStack, modules: approved.data.modules, bonuses: approved.data.bonuses })}\n\n${jsonInstruction("our page JSON: {title, theme, seo, sections: [...]}")}`,
          maxTokens: 16000,
        });
        const content = toDraftPage(page, { popupFormId: null, everyCtaToPopup: false });
        state.thankYouPage = (await run((tx) => tx.execute<{ id: string }>(sql`select app.ai_job_write_page(${jobId}::uuid, 'welcome', ${page.title}, ${JSON.stringify(content)}::jsonb) as id`)))[0]!.id;
        state.step = "done";
      } else {
        const output = { salesPageId: state.salesPage, thankYouPageId: state.thankYouPage, fromReview: (approved as { review_id?: string }).review_id ?? null };
        Object.assign(state, { step: undefined, revising: false, mode: "done" });
        await save();
        await run((tx) => tx.execute(sql`select app.ai_job_finish(${jobId}::uuid, 'needs_review', ${JSON.stringify(output)}::jsonb, null)`));
        return "finished";
      }
    }
    await save();
  }
  // Out of time: leave it running; the next runner pass picks it up once it looks stalled.
  await save();
  await run((tx) => tx.execute(sql`select app.ai_job_requeue(${jobId}::uuid)`));
  return "paused";
}

/**
 * Nurture sequences: one call per part (recovery, buyer emails in two halves, unlock, call booking, group posts), then
 * one document. A revision asks which parts the feedback touches and rewrites only those (plus any part a failed run
 * never finished).
 */
async function runNurture(
  run: Run,
  ctx: Ctx,
  call: (jobType: JobType, req: Omit<TextRequest, "provider" | "model" | "apiKey">) => Promise<TextResult>,
  deadline: number,
  state: Record<string, unknown>,
  save: () => Promise<unknown>,
  inputs: CamInputs,
): Promise<"finished" | "paused"> {
  const jobId = ctx.job.id;
  const parts = (state.parts ?? (state.parts = {})) as Partial<Record<NurturePart, unknown>>;
  const missing = () => NURTURE_PARTS.filter((p) => !parts[p]);
  const facts = `${factsBlock(inputs)}

Weekly call details: use {{custom_values.weekly_call}} (no invented dates or times).`;
  if (state.mode === "revise" && !state.revising) Object.assign(state, { revising: true, step: "pick", todo: [] });
  while (Date.now() < deadline) {
    if ((ctx as { blocked?: boolean }).blocked) throw new StopJob("This account reached its monthly AI budget. Ask the agency owner to raise the cap, then revise to continue.");
    const step = (state.step as string | undefined) ?? "draft";
    const feedback = state.revising && ctx.job.feedback ? ctx.job.feedback : "";
    if (step === "pick") {
      const done = NURTURE_PARTS.filter((p) => parts[p]);
      const picked = done.length
        ? (
            await callJson(call, "copy", revisePartsSchema, {
              prompt: `The client gave this feedback on their nurture sequences: "${feedback}"

Which parts does it touch? Parts: ${NURTURE_PARTS.map((p) => `${p} (${NURTURE_PART_LABELS[p]})`).join(", ")}. If it's general (voice, length, a fact used everywhere), list every part.

${jsonInstruction(`{"parts": [part keys]}`)}`,
              maxTokens: 300,
            })
          ).parts
        : [];
      state.todo = [...new Set([...(picked.length ? picked : NURTURE_PARTS), ...missing()])];
      state.step = "revise_part";
    } else if (step === "draft" || step === "revise_part") {
      const todo = step === "draft" ? missing() : ((state.todo as NurturePart[] | undefined) ?? []);
      const part = todo[0];
      if (!part) {
        state.step = "save";
        continue;
      }
      const schema = nurturePartSchemas[part] as z.ZodType<Record<string, unknown>>;
      const current = parts[part] ? `

CURRENT COPY FOR THIS PART (rewrite it; keep what works):
${JSON.stringify(parts[part])}` : "";
      const fix = feedback ? `

The client's feedback (apply it): ${feedback}` : "";
      const out = await callJson(call, "copy", schema, { prompt: `${facts}

${nurturePartPrompt(part, inputs)}${current}${fix}

${jsonInstruction(NURTURE_SHAPES[part])}`, maxTokens: 32000 });
      parts[part] = noEmDashes(out);
      if (step === "revise_part") state.todo = todo.slice(1);
    } else {
      if (missing().length) {
        state.step = "draft";
        continue;
      }
      const data = assembleNurture(parts);
      const title = `Nurture sequences: ${inputs.courseName}`;
      const itemId = (await run((tx) => tx.execute<{ id: string }>(sql`select app.ai_job_save_doc(${jobId}::uuid, 'nurture_sequence', ${title}, ${JSON.stringify(nurtureToContent(data))}::jsonb, ${JSON.stringify(data)}::jsonb) as id`)))[0]!.id;
      const output = { itemId, counts: { recovery: data.recovery.length, buyer: data.buyer.length, unlock: data.unlock.emails.length + 1, callBooking: data.callBooking.length * 2, groupPosts: data.community.weeks.reduce((n, w) => n + w.posts.length, 1) } };
      Object.assign(state, { step: undefined, todo: [], revising: false, mode: "done" });
      await save();
      await run((tx) => tx.execute(sql`select app.ai_job_finish(${jobId}::uuid, 'needs_review', ${JSON.stringify(output)}::jsonb, null)`));
      return "finished";
    }
    await save();
  }
  await save();
  await run((tx) => tx.execute(sql`select app.ai_job_requeue(${jobId}::uuid)`));
  return "paused";
}

/** Our draft page from a model page: ids, the popup form, and (sales pages) every button opens the popup. */
export function toDraftPage(page: z.infer<typeof aiPageSchema>, opts: { popupFormId: string | null; popupHeading?: string; everyCtaToPopup: boolean }): PageContent {
  const sections = page.sections.map((s) => {
    if (!opts.everyCtaToPopup) return s;
    const x = { ...s } as Record<string, unknown>;
    if ("ctaHref" in x && x.ctaLabel) x.ctaHref = POPUP_HREF;
    if ("secondaryCtaHref" in x) x.secondaryCtaHref = x.secondaryCtaLabel ? POPUP_HREF : null;
    if (Array.isArray(x.plans)) x.plans = (x.plans as Record<string, unknown>[]).map((p) => ({ ...p, ctaHref: POPUP_HREF }));
    return x as typeof s;
  });
  return {
    theme: page.theme,
    seo: page.seo,
    sections: withIds(noEmDashes(sections)),
    popup: opts.everyCtaToPopup ? { formId: opts.popupFormId, heading: opts.popupHeading ?? "Get the course", subheading: "Enter your details, then pay on the next page." } : null,
  };
}

const ENV_KEYS: Record<GenProvider, string> = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY", xai: "XAI_API_KEY", openrouter: "OPENROUTER_API_KEY" };
const envKey = (ctx: Ctx, deps: RunnerDeps, provider: GenProvider) => {
  const env = deps.env ?? process.env;
  return env.AI_ENV_FALLBACK_AGENCY_ID === ctx.job.agency_id ? env[ENV_KEYS[provider]] || undefined : undefined;
};

function apiKeyFor(ctx: Ctx, deps: RunnerDeps, provider: GenProvider) {
  const sealed = ctx.keys[provider];
  const apiKey = sealed ? decryptSecret(sealed) : envKey(ctx, deps, provider);
  if (!apiKey) throw new StopJob(`Add your agency's ${provider} key in Agency → AI settings.`);
  return apiKey;
}

/** The agency's route for a job type, or the default, or a provider it has a key for (docs/AI-GENERATORS.md). */
const routeFor = (ctx: Ctx, deps: RunnerDeps, jobType: JobType) => pickRoute(jobType, ctx.routing[jobType], (p) => !!ctx.keys[p] || !!envKey(ctx, deps, p));

async function callModel(run: Run, ctx: Ctx, deps: RunnerDeps, jobType: JobType, req: Omit<TextRequest, "provider" | "model" | "apiKey">): Promise<TextResult> {
  const route = routeFor(ctx, deps, jobType);
  const apiKey = apiKeyFor(ctx, deps, route.provider);
  const skills = [ctx.skill!, ...ctx.dependencies];
  // The skill bodies and reference files are the cached prefix (identical across calls and jobs).
  const cachedSystem = skills.map((s) => [`# Skill: ${s.slug} (v${s.version})\n\n${s.prompt}`, ...s.references.map((r) => `## Reference: ${r.path}\n\n${r.content}`)].join("\n\n"));
  const res = await (deps.text ?? generateText)({ ...req, provider: route.provider, model: route.model, apiKey, cachedSystem, system: `${VOICE}\nClient account: ${ctx.account_name}.` });
  await recordUsage(run, ctx, deps, jobType, route, res.usage);
  return res;
}

/** Logs one call against the job (charged to whoever started it); flags the job when the cap is reached. */
async function recordUsage(run: Run, ctx: Ctx, deps: RunnerDeps, jobType: JobType, route: { provider: string; model: string }, u: Usage) {
  const rec = (
    await run((tx) =>
      tx.execute<{ r: { blocked: boolean; warn_now: boolean; recipients: string[]; spend: number; cap: number } }>(sql`select app.ai_job_record_usage(${ctx.job.id}::uuid, ${jobType}, ${route.provider}, ${route.model},
        ${u.inputTokens ?? 0}::int, ${u.outputTokens ?? 0}::int, ${u.cacheReadTokens ?? 0}::int, ${u.cacheWriteTokens ?? 0}::int, ${u.imageCount ?? 0}::int, ${u.quality ?? null}, ${u.batch ?? false}) as r`),
    )
  )[0]!.r;
  if (rec.warn_now && deps.onBudgetWarning) await deps.onBudgetWarning({ subAccountId: ctx.job.sub_account_id, recipients: rec.recipients, spend: Number(rec.spend), cap: Number(rec.cap) }).catch(() => undefined);
  if (rec.blocked) (ctx as { blocked?: boolean }).blocked = true;
}

/** A JSON answer checked against a schema; one retry with the error if the first answer doesn't fit. */
async function callJson<T>(call: (j: JobType, r: Omit<TextRequest, "provider" | "model" | "apiKey">) => Promise<TextResult>, jobType: JobType, schema: z.ZodType<T>, req: { prompt: string; maxTokens?: number; images?: TextRequest["images"] }): Promise<T> {
  let prompt = req.prompt;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await call(jobType, { prompt, maxTokens: req.maxTokens, images: req.images });
    const parsed = schema.safeParse(extractJson(res.text));
    if (parsed.success) return parsed.data;
    prompt = `${req.prompt}\n\nYour last answer wasn't valid: ${parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}. Reply with the JSON object only.`;
  }
  throw new StopJob("The model's answer didn't fit the expected format twice. Try again or revise.");
}

const funnelAssets = async (run: Run, jobId: string) => (await run((tx) => tx.execute<{ a: FunnelAsset[] }>(sql`select app.ai_job_funnel_assets(${jobId}::uuid) as a`)))[0]!.a;

/** Image jobs: product mockups, LMS banners, Meta image ads (see images.ts). */
async function runImages(run: Run, ctx: Ctx, deps: RunnerDeps, deadline: number, state: Record<string, unknown>, save: () => Promise<unknown>, inputs: CamInputs) {
  const jobId = ctx.job.id;
  const kind = ctx.job.kind as ImageKind;
  const imageRoute = routeFor(ctx, deps, "image");
  if (imageRoute.provider !== "openai" && imageRoute.provider !== "xai") throw new StopJob("Pick OpenAI or xAI for images in Agency → AI settings.");
  const call = (jobType: JobType, req: Omit<TextRequest, "provider" | "model" | "apiKey">) => callModel(run, ctx, deps, jobType, req);
  const batchRequested = ctx.job.input.batch === true;
  return runImageJob({
    jobId,
    kind,
    subAccountId: ctx.job.sub_account_id,
    inputs,
    state,
    feedback: ctx.job.feedback,
    deadline,
    batchRequested,
    imageRoute,
    skillPrefix: ctx.skill?.storage_prefix ?? null,
    storage: deps.storage ?? serverMediaStorage(deps.env ?? process.env),
    save: async () => void (await save()),
    blocked: () => !!(ctx as { blocked?: boolean }).blocked,
    json: (jobType, schema, prompt, images) => callJson(call, jobType, schema, { prompt, images, maxTokens: jobType === "vision_qa" ? 1500 : 16000 }),
    async image(req) {
      const apiKey = apiKeyFor(ctx, deps, imageRoute.provider);
      const res = await (deps.image ?? generateImage)({ provider: imageRoute.provider as "openai", model: imageRoute.model, apiKey, prompt: req.prompt, quality: req.quality, references: req.references, ...sizeFor(imageRoute.provider, imageRoute.model, req.w, req.h) });
      await recordUsage(run, ctx, deps, "image", imageRoute, res.usage);
      return Buffer.from(res.b64, "base64");
    },
    assets: () => funnelAssets(run, jobId),
    async approvedAdConcepts() {
      const d = (await run((tx) => tx.execute<{ d: { data: z.infer<typeof adCopySchema> | null } | null }>(sql`select app.ai_job_approved_doc(${jobId}::uuid, 'ad_copy') as d`)))[0]!.d;
      return d?.data?.concepts ?? null;
    },
    async saveAsset(item: ImageItem, path: string, size: number, hq: boolean, dims?: { width: number; height: number }) {
      return (
        await run((tx) =>
          tx.execute<{ id: string }>(sql`select app.ai_job_save_asset(${jobId}::uuid, ${item.key}, ${item.folder}, ${`${item.label}: ${item.title}`.slice(0, 200)}, ${path}, 'image/png',
            ${size}::int, ${dims?.width ?? item.w}::int, ${dims?.height ?? item.h}::int, ${hq ? "high" : "medium"}, ${hq}) as id`),
        )
      )[0]!.id;
    },
    async finish(status, output) {
      await run((tx) => tx.execute(sql`select app.ai_job_finish(${jobId}::uuid, ${status}, ${JSON.stringify(output)}::jsonb, null)`));
    },
    async wait(seconds) {
      await run((tx) => tx.execute(sql`select app.ai_job_wait(${jobId}::uuid, ${JSON.stringify(state)}::jsonb, ${seconds}::int)`));
    },
    batch: batchRequested && imageRoute.provider === "openai" ? (deps.batch ?? ((key: string) => openAiBatchClient(async () => new (await loadOpenAI()).default({ apiKey: key, timeout: 120_000, maxRetries: 1 }))))(apiKeyFor(ctx, deps, "openai")) : null,
    async recordBatchImages(count) {
      for (let i = 0; i < count; i++) await recordUsage(run, ctx, deps, "image", imageRoute, { imageCount: 1, quality: "medium", batch: true });
    },
  });
}

export function extractJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = trimmed.indexOf("{");
  const end = trimmed.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return null;
  }
}

export type { CamInputs };

// ── CAM inputs (one document per funnel) ────────────────────────────────────────────────
/** The CAM inputs for a funnel: the saved document, pre-filled from the funnel's settings. */
export async function getCamInputs(tx: UserTx, subAccountId: string, funnelId: string | null): Promise<{ itemId: string | null; inputs: CamInputs }> {
  const [doc] = await tx.execute<{ id: string; data: Record<string, unknown> | null }>(sql`
    select id, data from public.studio_items where sub_account_id = ${subAccountId}::uuid and item_type = 'cam_brief'
      and funnel_id is not distinct from ${funnelId}::uuid order by updated_at desc limit 1`);
  const [f] = funnelId ? await tx.execute<{ settings: Record<string, string> }>(sql`select settings from public.funnels where id = ${funnelId}::uuid and sub_account_id = ${subAccountId}::uuid`) : [];
  const s = f?.settings ?? {};
  const prefill = { price: s.price || "₹699", whatsappGroupLink: s.whatsappGroupLink || "", coachName: s.hostName || "" };
  return { itemId: doc?.id ?? null, inputs: camInputsSchema.parse({ ...prefill, ...Object.fromEntries(Object.entries(doc?.data ?? {}).filter(([, v]) => v !== "" && v !== null)) }) };
}

/** Changes only the given CAM inputs (the MCP connector's save_cam_inputs); returns the inputs as saved. */
export async function patchCamInputs(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, funnelId: string | null, patch: z.input<typeof camInputsPatch>): Promise<CamInputs> {
  const changes = Object.fromEntries(Object.entries(camInputsPatch.parse(patch)).filter(([, v]) => v !== undefined));
  const next = camInputsSchema.parse({ ...(await getCamInputs(tx, scope.subAccountId, funnelId)).inputs, ...changes });
  await saveCamInputs(tx, scope, funnelId, next);
  return next;
}

/** Saves the CAM inputs document for a funnel (people who can edit Project Studio drafts). */
export async function saveCamInputs(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, funnelId: string | null, input: z.input<typeof camInputsSchema>) {
  const data = camInputsSchema.parse(input);
  const { itemId } = await getCamInputs(tx, scope.subAccountId, funnelId);
  const content = { blocks: [{ type: "text" as const, text: `CAM inputs for ${data.courseName || "this course"}` }] };
  if (itemId) {
    const rows = await tx.execute<{ id: string }>(sql`update public.studio_items set data = ${JSON.stringify(data)}::jsonb, content = ${JSON.stringify(content)}::jsonb where id = ${itemId}::uuid returning id`);
    if (!rows.length) throw new UserFacingError("You can't edit the CAM inputs here.");
    return itemId;
  }
  try {
    const [row] = await tx.execute<{ id: string }>(sql`
      insert into public.studio_items (agency_id, sub_account_id, item_type, title, content, data, funnel_id, created_by)
      values (${scope.agencyId}::uuid, ${scope.subAccountId}::uuid, 'cam_brief', 'CAM inputs', ${JSON.stringify(content)}::jsonb, ${JSON.stringify(data)}::jsonb, ${funnelId}::uuid, ${scope.userId}::uuid) returning id`);
    return row!.id;
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "42501") throw new UserFacingError("You can't edit the CAM inputs here.");
    throw error;
  }
}
