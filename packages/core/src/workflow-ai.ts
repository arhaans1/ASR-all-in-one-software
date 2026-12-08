import type { UserTx } from "@asr/db";
import { z } from "zod";
import type { AiClient } from "./ai";
import { calendarChoices, communityChoices, courseChoices, formChoices, pageChoices, pipelineChoices, productChoices, webinarChoices } from "./choices";
import { UserFacingError } from "./errors";
import type { BrandContext } from "./page-ai";
import { checkExitGoals, checkTrigger, checkWorkflowSteps, stepReference, TRIGGER_EXAMPLES } from "./workflow-check";
import type { ExitGoal, WorkflowStep, WorkflowTrigger } from "./workflow-schema";

/**
 * "Build with AI" on the Automations page (docs/AUTOMATIONS-MCP.md "Build with AI"; GoHighLevel's Workflow AI builder).
 * The person describes the automation; the account's own AI writes the trigger, steps and exit goals as JSON, which go
 * through the same checks as MCP create_workflow. One retry with the problems if the first answer doesn't pass. The
 * result is saved by the caller as a draft: nothing runs until the person turns it on.
 */

export type WorkflowCatalog = {
  forms: { id: string; name: string }[];
  calendars: { id: string; name: string }[];
  products: { id: string; name: string }[];
  courses: { id: string; name: string }[];
  communities: { id: string; name: string }[];
  webinars: { id: string; name: string }[];
  pages: { id: string; name: string }[];
  pipelines: { id: string; name: string; stages: { id: string; name: string }[] }[];
};

/** What the AI may refer to by id: the account's own forms, calendars, products, courses, communities, webinars, pages and pipelines (RLS). */
export async function loadWorkflowCatalog(tx: UserTx, subAccountId: string): Promise<WorkflowCatalog> {
  const cap = <T>(rows: T[]) => rows.slice(0, 40);
  const forms = await formChoices(tx, subAccountId);
  const calendars = await calendarChoices(tx, subAccountId);
  const products = await productChoices(tx, subAccountId);
  const courses = await courseChoices(tx, subAccountId);
  const communities = await communityChoices(tx, subAccountId);
  const webinars = await webinarChoices(tx, subAccountId);
  const pages = await pageChoices(tx, subAccountId);
  const pipelines = await pipelineChoices(tx, subAccountId);
  return {
    forms: cap(forms),
    calendars: cap(calendars),
    products: cap(products),
    courses: cap(courses.map((c) => ({ id: c.id, name: c.title }))),
    communities: cap(communities.map((c) => ({ id: c.id, name: c.name }))),
    webinars: cap(webinars.map((w) => ({ id: w.id, name: w.title }))),
    pages: cap(pages.map((p) => ({ id: p.id, name: `${p.title} (/${p.slug})` }))),
    pipelines: cap(pipelines),
  };
}

/** Steps the AI isn't allowed to add: they delete data, call outside services or need ids it can't know. People add these themselves. */
const BLOCKED_STEPS = new Set(["delete_contact", "webhook", "custom_webhook", "meta_event", "start_workflow", "end_workflow", "assign_owner", "go_to"]);

const answerSchema = z.object({
  name: z.string().max(120),
  summary: z.string().max(1000),
  trigger_json: z.string().max(5000),
  steps_json: z.string().max(60_000),
  exit_on_json: z.string().max(2000),
});

function catalogText(c: WorkflowCatalog) {
  const list = (title: string, rows: { id: string; name: string }[]) => `${title}: ${rows.length ? rows.map((r) => `${r.name} = ${r.id}`).join("; ") : "none"}`;
  return [
    list("Forms", c.forms),
    list("Calendars", c.calendars),
    list("Products", c.products),
    list("Courses", c.courses),
    list("Communities", c.communities),
    list("Webinars", c.webinars),
    list("Pages", c.pages),
    `Pipelines: ${c.pipelines.length ? c.pipelines.map((p) => `${p.name} = ${p.id} (stages: ${p.stages.map((s) => `${s.name} = ${s.id}`).join(", ")})`).join("; ") : "none"}`,
  ].join("\n");
}

/** The instructions the model gets (exported for tests). */
export function workflowAiPrompt(brand: BrandContext, catalog: WorkflowCatalog, description: string) {
  const system = `You build marketing automations (workflows) in a CRM for ${brand.businessName}, a small business, usually in India. You answer with JSON that the CRM checks and saves as a draft for the team to review.

Triggers (one; examples, [] or null ids = any):
${TRIGGER_EXAMPLES.map((t) => JSON.stringify(t)).join("\n")}

Steps (in order; each example shows its fields):
${stepReference()}

Exit goals (optional; take a contact out early): {"type":"appointment_booked"}, {"type":"order_paid"}, {"type":"replied"}, {"type":"tag_added","tag":"buyer"}, {"type":"form_submitted"}.

Rules:
- Use only ids from the account's list below. Never invent ids. If the description needs something the account doesn't have (e.g. a form), use null / [] for "any" where the trigger allows it, and say so in the summary.
- Emails: {"type":"send_email","subject":"…","text":"…"} with plain text (blank lines between paragraphs). WhatsApp: {"type":"send_whatsapp","channel":"qr","body":"…"}. Write the messages in full, warm and short, in the language the description is written in, with merge fields like {{contact.first_name}}. Never invent prices, links, discounts or phone numbers; write a placeholder in square brackets instead, e.g. [add the link].
- Don't use these steps: ${[...BLOCKED_STEPS].join(", ")}.
- Use waits between messages. Keep it to what was asked; at most 20 steps.
${brand.voice ? `- Tone of voice for messages: ${brand.voice}\n` : ""}
Answer fields: name (short), summary (one or two sentences on what it does and anything the team must fill in), trigger_json (one trigger object), steps_json (an array of steps), exit_on_json (an array, often []).

The account has:
${catalogText(catalog)}`;
  return { system, prompt: `Build this automation: ${description.trim().slice(0, 2000)}` };
}

const uuidRe = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new UserFacingError(`${what} isn't valid JSON.`);
  }
}

/** Fills what the AI may leave out (step ids; plain-text emails as stored) and refuses blocked steps and unknown ids. */
function normaliseSteps(raw: unknown, known: Set<string>): unknown[] {
  if (!Array.isArray(raw)) throw new UserFacingError("steps_json must be an array.");
  let n = 0;
  // Step ids must be unique in the workflow (run history and email stats hang off them): repeats get a new one.
  const used = new Set<string>();
  const fix = (s: unknown): unknown => {
    if (!s || typeof s !== "object") return s;
    const step = { ...(s as Record<string, unknown>) };
    n += 1;
    if (n > 20) throw new UserFacingError("Use at most 20 steps (counting the steps inside If / else branches).");
    if (typeof step.id !== "string" || !step.id.trim() || used.has(step.id)) {
      let k = n;
      while (used.has(`ai${k}`)) k++;
      step.id = `ai${k}`;
    }
    used.add(step.id as string);
    if (BLOCKED_STEPS.has(String(step.type))) throw new UserFacingError(`Step ${n}: don't use ${String(step.type)} steps.`);
    if (step.type === "send_email") {
      const text = typeof step.text === "string" ? step.text : typeof step.body === "string" ? step.body : "";
      delete step.text;
      delete step.preheader;
      step.body = text;
      step.design = null;
      step.templateId = null;
    }
    if (step.type === "if_else") {
      step.yes = Array.isArray(step.yes) ? step.yes.map(fix) : [];
      step.branches = Array.isArray(step.branches)
        ? step.branches.map((b: unknown, k: number) => {
            const br = b && typeof b === "object" ? { ...(b as Record<string, unknown>) } : {};
            if (typeof br.id !== "string" || !br.id.trim() || used.has(br.id)) br.id = `${String(step.id)}_b${k + 1}`;
            used.add(br.id as string);
            return { ...br, steps: Array.isArray(br.steps) ? br.steps.map(fix) : [] };
          })
        : [];
      step.no = Array.isArray(step.no) ? step.no.map(fix) : [];
    }
    return step;
  };
  const steps = raw.map(fix);
  const unknown = [...JSON.stringify(steps).matchAll(uuidRe)].map((m) => m[0]).find((id) => !known.has(id.toLowerCase()));
  if (unknown) throw new UserFacingError(`The steps use an id that isn't in the account's list (${unknown}).`);
  return steps;
}

export type BuiltWorkflow = { name: string; summary: string; trigger: WorkflowTrigger; steps: WorkflowStep[]; exitOn: ExitGoal[] };

function checkAnswer(a: z.infer<typeof answerSchema>, catalog: WorkflowCatalog): BuiltWorkflow {
  const known = new Set(
    [...catalog.forms, ...catalog.calendars, ...catalog.products, ...catalog.courses, ...catalog.communities, ...catalog.webinars, ...catalog.pages, ...catalog.pipelines, ...catalog.pipelines.flatMap((p) => p.stages)].map((r) => r.id.toLowerCase()),
  );
  const rawTrigger = parseJson(a.trigger_json, "trigger_json");
  const badTriggerId = [...JSON.stringify(rawTrigger).matchAll(uuidRe)].map((m) => m[0]).find((id) => !known.has(id.toLowerCase()));
  if (badTriggerId) throw new UserFacingError(`The trigger uses an id that isn't in the account's list (${badTriggerId}).`);
  if (rawTrigger && typeof rawTrigger === "object" && (rawTrigger as { type?: unknown }).type === "inbound_webhook") throw new UserFacingError("Don't use the inbound_webhook trigger.");
  const trigger = checkTrigger(rawTrigger);
  const steps = checkWorkflowSteps(normaliseSteps(parseJson(a.steps_json, "steps_json"), known));
  if (!steps.length) throw new UserFacingError("Add at least one step.");
  const goals = parseJson(a.exit_on_json || "[]", "exit_on_json");
  const exitOn = checkExitGoals(Array.isArray(goals) ? goals : []);
  return { name: a.name.trim().slice(0, 120) || "AI automation", summary: a.summary.trim(), trigger, steps, exitOn };
}

/** Asks the AI for the automation and checks it; one more try with the problems when the first answer doesn't pass. */
export async function buildWorkflowWithAi(ai: AiClient, brand: BrandContext, catalog: WorkflowCatalog, description: string) {
  if (description.trim().length < 10) throw new UserFacingError("Describe the automation in a sentence or two: what starts it and what should happen.");
  const { system, prompt } = workflowAiPrompt(brand, catalog, description);
  const usage = { inputTokens: 0, outputTokens: 0 };
  let ask = prompt;
  for (let attempt = 1; ; attempt++) {
    const r = await ai.generate({ system, prompt: ask, schema: answerSchema, name: "workflow" });
    usage.inputTokens += r.inputTokens;
    usage.outputTokens += r.outputTokens;
    try {
      return { workflow: checkAnswer(r.data, catalog), usage, attempts: attempt };
    } catch (e) {
      if (!(e instanceof UserFacingError) || attempt >= 2) {
        if (e instanceof UserFacingError) throw new UserFacingError(`The AI's automation didn't pass the checks (${e.message}). Try describing it differently, or build it step by step.`);
        throw e;
      }
      ask = `${prompt}\n\nYour previous answer was:\n${JSON.stringify(r.data).slice(0, 20_000)}\n\nIt didn't pass the checks: ${e.message}\nFix it and answer again.`;
    }
  }
}
