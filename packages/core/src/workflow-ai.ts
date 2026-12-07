/**
 * "Build with AI" on the Automations page (GHL's workflow AI builder): the person describes an automation in plain
 * words; their own AI key (Claude, ChatGPT, Grok or OpenRouter, billed to the client) drafts the trigger, steps and exit
 * goals in the same shape the MCP tool `create_workflow` takes; every part goes through the same checks as a saved
 * workflow, and it's saved as a draft (off) for the person to review. Docs: docs/AUTOMATIONS-MCP.md "Build with AI".
 */
import { calendars, courses, forms, pipelines, pipelineStages, products, webinars, type UserTx } from "@asr/db";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { createAiClient, type AiClient, type AiCredential } from "./ai";
import { createWorkflow, saveWorkflow } from "./automations";
import { listTags } from "./contacts";
import { isPermissionDenied, UserFacingError } from "./errors";
import { prepareAiRequest, recordAiUsage, type BrandContext } from "./page-ai";
import { checkExitGoals, checkTrigger, checkWorkflowSteps, stepReference, TRIGGER_EXAMPLES } from "./workflow-check";

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Scope = { agencyId: string; subAccountId: string; userId: string };
export type WorkflowAiDeps = { ai?: (credential: AiCredential) => AiClient };

export const workflowAiInput = z.object({
  description: z.string().trim().min(10, "Describe the automation in a sentence or two").max(2000, "Keep the description under 2,000 characters"),
  folder: z.string().trim().max(40).nullish(),
});

/** Steps the AI may not add (they can't be undone); a person can still add them in the builder. */
const NOT_FOR_AI = new Set(["delete_contact", "remove_opportunity"]);

/** What the account has, so the AI can pick real forms, calendars, products, pipelines and tags (as the person, RLS). */
export type WorkflowAiContext = {
  forms: { id: string; name: string }[];
  calendars: { id: string; name: string }[];
  products: { id: string; name: string }[];
  webinars: { id: string; name: string }[];
  courses: { id: string; name: string }[];
  pipelines: { id: string; name: string; stages: { id: string; name: string }[] }[];
  tags: string[];
};

export async function workflowAiContext(tx: UserTx, subAccountId: string): Promise<WorkflowAiContext> {
  const [f, c, p, w, co, pl, st, tags] = await Promise.all([
    tx.select({ id: forms.id, name: forms.name }).from(forms).where(eq(forms.subAccountId, subAccountId)).orderBy(asc(forms.name)).limit(60),
    tx.select({ id: calendars.id, name: calendars.name }).from(calendars).where(eq(calendars.subAccountId, subAccountId)).orderBy(asc(calendars.name)).limit(40),
    tx.select({ id: products.id, name: products.name }).from(products).where(eq(products.subAccountId, subAccountId)).orderBy(asc(products.name)).limit(60),
    tx.select({ id: webinars.id, name: webinars.title }).from(webinars).where(eq(webinars.subAccountId, subAccountId)).orderBy(asc(webinars.title)).limit(30),
    tx.select({ id: courses.id, name: courses.title }).from(courses).where(eq(courses.subAccountId, subAccountId)).orderBy(asc(courses.title)).limit(30),
    tx.select({ id: pipelines.id, name: pipelines.name }).from(pipelines).where(eq(pipelines.subAccountId, subAccountId)).orderBy(asc(pipelines.name)).limit(20),
    tx.select({ id: pipelineStages.id, name: pipelineStages.name, pipelineId: pipelineStages.pipelineId }).from(pipelineStages).where(eq(pipelineStages.subAccountId, subAccountId)).orderBy(asc(pipelineStages.position)),
    listTags(tx, subAccountId),
  ]);
  return {
    forms: f,
    calendars: c,
    products: p,
    webinars: w,
    courses: co,
    pipelines: pl.map((x) => ({ ...x, stages: st.filter((s) => s.pipelineId === x.id).map(({ id, name }) => ({ id, name })) })),
    tags: [...tags].sort((a, b) => b.count - a.count).slice(0, 60).map((t) => t.tag),
  };
}

const list = (label: string, rows: { id: string; name: string }[]) => (rows.length ? `${label}:\n${rows.map((r) => `- ${r.name} (id ${r.id})`).join("\n")}` : `${label}: none yet`);

/** The instructions (exported for tests). */
export function workflowAiPrompt(brand: BrandContext, ctx: WorkflowAiContext, description: string) {
  const system = `You build marketing automations (workflows) for ${brand.businessName}, a small business (often in India), in a CRM. You return one automation as JSON.

The account has:
${list("Forms", ctx.forms)}
${list("Calendars", ctx.calendars)}
${list("Products", ctx.products)}
${list("Webinars", ctx.webinars)}
${list("Courses", ctx.courses)}
${ctx.pipelines.length ? `Pipelines:\n${ctx.pipelines.map((p) => `- ${p.name} (id ${p.id}); stages: ${p.stages.map((s) => `${s.name} (id ${s.id})`).join(", ") || "none"}`).join("\n")}` : "Pipelines: none yet"}
Tags in use: ${ctx.tags.length ? ctx.tags.join(", ") : "none yet"}

Known facts about the business (the only facts you may put in messages):
${brand.facts.length ? brand.facts.map((f) => `- ${f.name}: ${f.value}`).join("\n") : "(none given)"}

Triggers (one example of each type; empty id lists mean any, null means any):
${TRIGGER_EXAMPLES.map((t) => JSON.stringify(t)).join("\n")}

Steps (every type with an example and its fields):
${stepReference()}

Exit goals (optional, take a contact out early): [{"type":"order_paid"}, {"type":"appointment_booked"}, {"type":"replied"}, {"type":"tag_added","tag":"buyer"}, {"type":"form_submitted"}]

Rules:
- Use only ids from the lists above. If the description names a form, calendar, product, webinar, course, pipeline or stage that isn't listed, use null / an empty list (meaning any) and say so in "summary".
- Emails: send_email with "subject" and "text" (plain text, short paragraphs separated by a blank line, starting "Hi {{contact.first_name | there}},") and a "preheader". WhatsApp: send_whatsapp with "channel": "qr" unless the description asks for the official API, and a short "body".
- Messages are short, warm and specific. Never invent prices, dates, offers, links or phone numbers: where one is needed write a placeholder in square brackets, e.g. "[add the webinar link]".
- Put a wait between messages (minutes, hours or days) so people aren't sent everything at once. At most 20 steps.
- Never use the steps ${[...NOT_FOR_AI].join(" or ")}.
- "name": a short name for the automation (under 60 characters). "summary": one or two plain sentences on what it does and anything the person must fill in or check.
- "workflow_json": a JSON string of {"trigger": {...}, "steps": [...], "exit_on": [...]} exactly as in the examples.`;
  return { system, prompt: `Build this automation: ${description}` };
}

const aiSchema = z.object({ name: z.string().max(300), summary: z.string().max(2000), workflow_json: z.string().max(100_000) });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids the AI may use: everything in the account context. */
function knownIds(ctx: WorkflowAiContext) {
  return new Set([...ctx.forms, ...ctx.calendars, ...ctx.products, ...ctx.webinars, ...ctx.courses, ...ctx.pipelines, ...ctx.pipelines.flatMap((p) => p.stages)].map((r) => r.id));
}

function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => strings(x, out));
  return out;
}

/** The AI's simple step shape (send_email with text / preheader; If / else branches the same) into stored steps. */
function toStoredSteps(raw: unknown[]) {
  let n = 0;
  const build = (s: unknown): Record<string, unknown> => {
    n += 1;
    const step = { ...(s && typeof s === "object" ? (s as Record<string, unknown>) : {}) };
    const type = String(step.type ?? "");
    if (NOT_FOR_AI.has(type)) throw new UserFacingError(`Step ${n}: ${type} isn't allowed here.`);
    const id = typeof step.id === "string" && step.id ? step.id.slice(0, 40) : `ai${n}_${Math.random().toString(36).slice(2, 7)}`;
    if (type === "send_email") {
      const text = typeof step.text === "string" ? step.text.trim() : typeof step.body === "string" ? step.body.trim() : "";
      const preheader = typeof step.preheader === "string" ? step.preheader.trim().slice(0, 200) : "";
      if (!text) throw new UserFacingError(`Step ${n} (send_email): the email has no text.`);
      const design = preheader
        ? { version: 1, brandColor: "#4f46e5", background: "#ffffff", preheader, blocks: text.split(/\n{2,}/).map((p, i) => ({ id: `t${i + 1}`, type: "text", text: p.trim(), align: "left" })) }
        : null;
      return { id, type, subject: typeof step.subject === "string" ? step.subject.slice(0, 200) : "", body: text, design, templateId: null };
    }
    if (type === "if_else") return { ...step, id, yes: (Array.isArray(step.yes) ? step.yes : []).map(build), no: (Array.isArray(step.no) ? step.no : []).map(build) };
    return { ...step, id };
  };
  return checkWorkflowSteps(raw.map(build));
}

/** Parses and checks the AI's answer; throws a UserFacingError naming the problem (fed back to the AI once). */
export function checkAiWorkflow(json: string, ctx: WorkflowAiContext) {
  let parsed: { trigger?: unknown; steps?: unknown; exit_on?: unknown };
  try {
    parsed = JSON.parse(json.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new UserFacingError("workflow_json isn't valid JSON.");
  }
  const steps = Array.isArray(parsed.steps) ? parsed.steps : [];
  if (!steps.length) throw new UserFacingError("The automation has no steps.");
  if (steps.length > 20) throw new UserFacingError("Use at most 20 steps.");
  const known = knownIds(ctx);
  const unknown = strings([parsed.trigger, steps, parsed.exit_on]).filter((s) => UUID.test(s) && !known.has(s));
  if (unknown.length) throw new UserFacingError(`These ids aren't in the account: ${[...new Set(unknown)].slice(0, 5).join(", ")}. Use only listed ids, or null for any.`);
  const trigger = checkTrigger(parsed.trigger ?? { type: "form_submitted" });
  return { trigger, steps: toStoredSteps(steps), exitOn: checkExitGoals(Array.isArray(parsed.exit_on) ? parsed.exit_on.slice(0, 10) : []) };
}

/**
 * Builds a draft automation from a description: checks the plan's AI limit and loads the client's key and the
 * account's forms, calendars, products, pipelines and tags (as the person), asks their AI (outside any transaction;
 * once more with the problem if its answer doesn't pass the checks), records the usage, then saves it as a draft.
 */
export async function buildWorkflowWithAi(run: Runner, scope: Scope, raw: z.input<typeof workflowAiInput>, deps: WorkflowAiDeps = {}) {
  const input = workflowAiInput.parse(raw);
  const { credential, brand, ctx } = await run(async (tx) => {
    try {
      const { credential, brand } = await prepareAiRequest(tx, scope);
      return { credential, brand, ctx: await workflowAiContext(tx, scope.subAccountId) };
    } catch (error) {
      if (isPermissionDenied(error)) throw new UserFacingError("Building with AI uses the account's AI key, which needs access to Funnels & Websites. Ask an admin.");
      throw error;
    }
  });
  const ai = deps.ai ? deps.ai(credential) : createAiClient(credential);
  const { system, prompt } = workflowAiPrompt(brand, ctx, input.description);
  let tokens = { inputTokens: 0, outputTokens: 0 };
  let answer: z.infer<typeof aiSchema> | null = null;
  let checked: ReturnType<typeof checkAiWorkflow> | null = null;
  let problem = "";
  for (let attempt = 0; attempt < 2 && !checked; attempt++) {
    const ask = attempt === 0 ? prompt : `${prompt}\n\nYour last answer had a problem: ${problem}\nReturn the whole automation again, fixed.\nLast answer's workflow_json:\n${answer?.workflow_json.slice(0, 20_000) ?? ""}`;
    const out: { data: z.infer<typeof aiSchema>; inputTokens: number; outputTokens: number } = await ai.generate({ system, prompt: ask, schema: aiSchema, name: "workflow" });
    tokens = { inputTokens: tokens.inputTokens + out.inputTokens, outputTokens: tokens.outputTokens + out.outputTokens };
    answer = out.data;
    try {
      checked = checkAiWorkflow(answer.workflow_json, ctx);
    } catch (error) {
      if (!(error instanceof UserFacingError)) throw error;
      problem = error.message;
    }
  }
  await run((tx) => recordAiUsage(tx, scope, { provider: ai.provider, model: ai.model, feature: "workflow_builder", ...tokens }));
  if (!checked || !answer) throw new UserFacingError(`The AI's automation didn't pass the checks (${problem}). Try again, or describe it more simply.`);
  const name = answer.name.trim().slice(0, 120) || "AI automation";
  const done = checked;
  const id = await run(async (tx) => {
    const wid = await createWorkflow(tx, scope, name, input.folder ?? null);
    await saveWorkflow(tx, scope.subAccountId, wid, { name, trigger: done.trigger, steps: done.steps, exitOn: done.exitOn });
    return wid;
  });
  return { id, name, summary: answer.summary.trim().slice(0, 600) };
}
