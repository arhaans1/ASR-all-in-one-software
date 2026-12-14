/**
 * "Build with AI" on the Forms page (GHL's AI form builder): the person describes the form; their own AI key (Claude,
 * ChatGPT, Grok or OpenRouter, billed to the client) drafts the questions and settings in the same shape the MCP tool
 * `create_form` takes, the form builder's checks run on it, and it's saved for the person to review and add to a page.
 * Docs: docs/FORMS.md "Build with AI".
 */
import type { UserTx } from "@asr/db";
import { z, ZodError } from "zod";
import { createAiClient, type AiClient, type AiCredential } from "./ai";
import { listCustomFields } from "./custom-fields";
import { isPermissionDenied, UserFacingError } from "./errors";
import { FIELD_KINDS } from "./form-schema";
import { checkNewFormSpec, createFormFromSpec, type FormSpecField, type FormSpecSettings } from "./form-spec";
import { prepareAiRequest, recordAiUsage, type BrandContext } from "./page-ai";

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Scope = { agencyId: string; subAccountId: string; userId: string };
export type FormAiDeps = { ai?: (credential: AiCredential) => AiClient };

export const formAiInput = z.object({
  description: z.string().trim().min(10, "Describe the form in a sentence or two").max(2000, "Keep the description under 2,000 characters"),
});

/** The account's contact custom fields a form can fill (key, label, type, choices). */
export type FormAiContext = { customFields: { key: string; label: string; type: string; options: string[]; readOnly: boolean }[] };

/** Settings the AI may set; the look, pop-up header, redirects and Meta events stay with the person. */
const SETTING_KEYS = ["submitLabel", "successMessage", "tags", "layout", "scoring", "disqualify"] as const;
export const FORM_AI_MAX_FIELDS = 25;

/** The instructions (exported for tests). */
export function formAiPrompt(brand: BrandContext, ctx: FormAiContext, description: string) {
  const custom = ctx.customFields.filter((f) => !f.readOnly);
  const system = `You build lead forms for ${brand.businessName}, a small business (often in India), in a CRM. You return one form as JSON.

Every answer is saved on the contact. Field kinds:
- Contact details: full_name, first_name, last_name, email, phone, company (saved on the contact; use these, not text questions, for them).
- "custom": fills one of the account's contact custom fields below (give its "customFieldKey"); use it when a question matches one.
- Questions: text, textarea, select, radio, checkboxes (these three need "options"), date, number, rating ("scale": "stars" for 1 to 5, "nps" for 0 to 10), consent (a tick box, e.g. "I agree to be contacted on WhatsApp"), signature, file (the person attaches one PDF, Word, Excel or PowerPoint file or a photo, up to 10 MB).
- Layout: heading (a title line between groups, "label" is the text), page_break (starts the next step of a multi-step form).
- "hidden" with "param": captures a link parameter, e.g. {"kind":"hidden","label":"Coupon","param":"coupon"}.
Each field: {"id"?, "kind", "label", "required"?, "placeholder"?, "options"?, "scale"?, "customFieldKey"?, "showIf"? {"fieldId","equals"} (only on a field below the one it depends on), "jumps"? [{"equals","to"}] (select / radio / rating in a multi-step form: an answer goes to a later page_break id, or "submit")}. Give "id"s (short, like "budget") to fields that showIf, jumps, scoring or disqualify rules refer to.

The account's contact custom fields:
${custom.length ? custom.map((f) => `- ${f.label} (key ${f.key}, ${f.type}${f.options.length ? `: ${f.options.slice(0, 10).join(" / ")}` : ""})`).join("\n") : "(none)"}

Known facts about the business (the only facts you may use):
${brand.facts.length ? brand.facts.map((f) => `- ${f.name}: ${f.value}`).join("\n") : "(none given)"}

Settings (all optional): {"submitLabel": "Book my free call", "successMessage": "Thanks! We'll WhatsApp you within a day.", "tags": ["lead"], "layout": "steps" | "one_per_screen", "scoring": {"enabled": true, "points": {"<field id>": {"<answer>": 10}}, "outcomes": [{"label": "Hot", "min": 20, "max": 100, "tags": ["hot-lead"], "message": "..."}]}, "disqualify": {"rules": [{"fieldId": "<field id>", "equals": "<answer>"}], "tags": ["not-a-fit"], "message": "..."}}

Rules:
- Every form has an email or a phone field (usually name, phone and email first). Ask only what the description needs: short forms convert better. At most ${FORM_AI_MAX_FIELDS} fields.
- Labels are short, plain questions; choices are short. For an Indian audience, phone numbers are asked as "WhatsApp number" when the form is for WhatsApp follow-up.
- Use "one_per_screen" only for surveys, quizzes and assessments; use page_break steps only when the form is long.
- Scoring only when the description asks for a quiz, assessment or lead scoring; disqualify only when it describes who isn't a fit.
- Never invent prices, dates, offers or links: in messages write a placeholder in square brackets, e.g. "[add the date]".
- "name": a short name for the form (under 60 characters). "summary": one or two plain sentences on what it asks and anything to check.
- "form_json": a JSON string of {"fields": [...], "settings": {...}}.`;
  return { system, prompt: `Build this form: ${description}` };
}

const aiSchema = z.object({ name: z.string().max(300), summary: z.string().max(2000), form_json: z.string().max(100_000) });

const kinds = new Set<string>(FIELD_KINDS);

/** Parses and checks the AI's answer; throws a UserFacingError naming the problem (fed back to the AI once). */
export function checkAiForm(json: string, name: string, ctx: FormAiContext): { name: string; fields: FormSpecField[]; settings: FormSpecSettings } {
  let parsed: { fields?: unknown; settings?: unknown };
  try {
    parsed = JSON.parse(json.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new UserFacingError("form_json isn't valid JSON.");
  }
  const fields = Array.isArray(parsed.fields) ? (parsed.fields as Record<string, unknown>[]) : [];
  if (!fields.length) throw new UserFacingError("The form has no fields.");
  if (fields.length > FORM_AI_MAX_FIELDS) throw new UserFacingError(`Use at most ${FORM_AI_MAX_FIELDS} fields.`);
  const bad = fields.map((f) => String(f?.kind ?? "")).filter((k) => !kinds.has(k));
  if (bad.length) throw new UserFacingError(`Unknown field kinds: ${[...new Set(bad)].join(", ")}.`);
  const raw = parsed.settings && typeof parsed.settings === "object" ? (parsed.settings as Record<string, unknown>) : {};
  const settings = Object.fromEntries(SETTING_KEYS.filter((k) => raw[k] !== undefined && raw[k] !== null).map((k) => [k, raw[k]])) as FormSpecSettings;
  if (settings.disqualify) settings.disqualify = { ...settings.disqualify, redirectUrl: null };
  if (settings.scoring?.outcomes) settings.scoring = { ...settings.scoring, outcomes: settings.scoring.outcomes.map((o) => ({ ...o, redirectUrl: null })) };
  const clean = { name: name.trim().slice(0, 120) || "AI form", fields: fields as FormSpecField[], settings };
  try {
    checkNewFormSpec(clean, ctx.customFields);
  } catch (error) {
    if (error instanceof ZodError) throw new UserFacingError(error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "form"}: ${i.message}`).join("; "));
    throw error;
  }
  return clean;
}

/**
 * Builds a form from a description: checks the plan's AI limit and loads the client's key and the account's contact
 * custom fields (as the person), asks their AI (outside any transaction; once more with the problem if its answer
 * doesn't pass the checks), records the usage, then saves the form.
 */
export async function buildFormWithAi(run: Runner, scope: Scope, raw: z.input<typeof formAiInput>, deps: FormAiDeps = {}) {
  const input = formAiInput.parse(raw);
  const { credential, brand, ctx } = await run(async (tx) => {
    try {
      const { credential, brand } = await prepareAiRequest(tx, scope);
      const defs = await listCustomFields(tx, scope.subAccountId);
      return { credential, brand, ctx: { customFields: defs.map((d) => ({ key: d.key, label: d.label, type: d.type, options: d.options, readOnly: d.readOnly })) } };
    } catch (error) {
      if (isPermissionDenied(error)) throw new UserFacingError("Building with AI uses the account's AI key, which needs access to Funnels & Websites. Ask an admin.");
      throw error;
    }
  });
  const ai = deps.ai ? deps.ai(credential) : createAiClient(credential);
  const { system, prompt } = formAiPrompt(brand, ctx, input.description);
  let tokens = { inputTokens: 0, outputTokens: 0 };
  let answer: z.infer<typeof aiSchema> | null = null;
  let checked: ReturnType<typeof checkAiForm> | null = null;
  let problem = "";
  for (let attempt = 0; attempt < 2 && !checked; attempt++) {
    const ask = attempt === 0 ? prompt : `${prompt}\n\nYour last answer had a problem: ${problem}\nReturn the whole form again, fixed.\nLast answer's form_json:\n${answer?.form_json.slice(0, 20_000) ?? ""}`;
    const out: { data: z.infer<typeof aiSchema>; inputTokens: number; outputTokens: number } = await ai.generate({ system, prompt: ask, schema: aiSchema, name: "form" });
    tokens = { inputTokens: tokens.inputTokens + out.inputTokens, outputTokens: tokens.outputTokens + out.outputTokens };
    answer = out.data;
    try {
      checked = checkAiForm(answer.form_json, answer.name, ctx);
    } catch (error) {
      if (!(error instanceof UserFacingError)) throw error;
      problem = error.message;
    }
  }
  await run((tx) => recordAiUsage(tx, scope, { provider: ai.provider, model: ai.model, feature: "form_builder", ...tokens }));
  if (!checked || !answer) throw new UserFacingError(`The AI's form didn't pass the checks (${problem}). Try again, or describe it more simply.`);
  const done = checked;
  const form = await run((tx) => createFormFromSpec(tx, scope, done));
  return { id: form.id, name: form.name, summary: answer.summary.trim().slice(0, 600) };
}
