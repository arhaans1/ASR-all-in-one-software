/**
 * "Find with AI" on the contacts list (GHL's AI search): a sentence like "WhatsApp leads from Instagram this month
 * without a deal" becomes the list's own filters (tags, dates, fields, owner, deals), checked against the account's
 * real tags, fields, people and pipelines. The filters fill the Filter contacts dialog for the person to check and
 * apply; nothing else happens. The account's own AI key writes it (billed to the client).
 * Docs: docs/CONTACTS.md "Find with AI".
 */
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { createAiClient, type AiClient, type AiCredential } from "./ai";
import { listTags } from "./contacts";
import { cleanFilter, contactFilterSchema, dateCompareKind, DEAL_STATUSES, fieldOpsFor, isEmptyFilter, isNumberValue, STANDARD_FILTER_FIELDS, VALUELESS_OPS, type ContactFilter } from "./contact-filter";
import { listCustomFields } from "./custom-fields";
import { isPermissionDenied, UserFacingError } from "./errors";
import { oneByOne } from "./one-by-one";
import { prepareAiRequest, recordAiUsage } from "./page-ai";
import { listAccountPeople } from "./permissions";
import { listPipelinesWithStages } from "./pipelines";

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Scope = { agencyId: string; subAccountId: string };
export type ContactFilterAiDeps = { ai?: (credential: AiCredential) => AiClient; today?: string };

export const findWithAiInput = z.string().trim().min(3, "Say who you're looking for").max(500, "Keep it under 500 characters");

/** What the AI may use (exported for tests). */
export type FilterAiContext = {
  tags: string[];
  fields: { key: string; label: string; type: string }[];
  people: { id: string; name: string }[];
  pipelines: { id: string; name: string; stages: { id: string; name: string }[] }[];
  today: string;
};

const MAX_TAGS = 200;

/** The instructions for the AI (exported for tests). */
export function filterAiPrompt(c: FilterAiContext, text: string, problem?: string) {
  const fields = [
    ...Object.entries(STANDARD_FILTER_FIELDS).map(([key, label]) => `- ${key} (${label}; ${key === "lead_score" ? "number" : "text"})`),
    ...c.fields.map((f) => `- ${f.key} (${f.label}; ${f.type})`),
  ].join("\n");
  const system = `You turn a description of contacts into filters for a CRM's contacts list. Reply with "filter_json": a JSON object using only these keys (leave out what isn't asked for), and "note": one short sentence saying what you filtered on and anything you couldn't.

Keys:
- q: text to search in name, email, phone and company (only for a specific name, email, number or company)
- tagsAll / tagsAny / tagsNone: arrays of tags (has all of / any of / none of). Use only tags from the list below, spelled exactly.
- source: the contact's source, e.g. "Facebook Lead Ads", "Website form"
- createdPreset: "today", "yesterday", "this_week" (Monday to today), "7d", "this_month", "last_month", "30d", "90d" or "365d" (when it was added)
- createdFrom / createdTo: dates "YYYY-MM-DD" (added on or after / on or before); createdWithinDays: a number (added in the last N days)
- has / missing: arrays of "email" and/or "phone"
- emailable: true for contacts who can get marketing email
- dnd: array of "email" and/or "whatsapp" (Do not disturb on)
- owner: "none" for no owner, or a person's id from the list below
- fields: up to 10 conditions {"key", "op", "value"}; op is one of: is, is_not, contains, empty, not_empty (text), before, after (dates, value "YYYY-MM-DD"), gt, lt (numbers). Use only the field keys below.
- deal: {"pipelineId", "stageId", "status" (open, won, lost, abandoned), "none": true for contacts with no deal}; ids from the list below; {} means "has any deal".
- stages: lifecycle stages, any of "lead", "prospect" (has an open deal), "customer" (paid or won a deal in the last 12 months), "past_customer" (paid or won before that); use this for "customers", "paying clients", "past customers", "prospects".

Today is ${c.today} (India). "This month" starts on the 1st; "last week" is the last 7 days.

Tags: ${c.tags.length ? c.tags.join(", ") : "(none yet)"}

Fields:
${fields}

People (owners):
${c.people.length ? c.people.map((p) => `- ${p.id}: ${p.name}`).join("\n") : "(none)"}

Pipelines and stages:
${c.pipelines.length ? c.pipelines.map((p) => `- ${p.id}: ${p.name}\n${p.stages.map((s) => `  - ${s.id}: ${s.name}`).join("\n")}`).join("\n") : "(no deals module)"}

When something can't be expressed with these keys, leave it out and say so in "note". Never make up tags, field keys or ids.`;
  const prompt = `${text}${problem ? `\n\nYour last answer had a problem: ${problem}. Fix it.` : ""}`;
  return { system, prompt };
}

/**
 * Checks the AI's filters against the account (exported for tests). Unknown tags are dropped (listed in `dropped`),
 * anything else that doesn't fit is an error the AI gets one more try at.
 */
export function checkAiFilter(json: string, c: FilterAiContext): { filter: ContactFilter; dropped: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(json || "{}");
  } catch {
    throw new UserFacingError("filter_json isn't valid JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new UserFacingError("filter_json must be an object");
  const parsed = contactFilterSchema.safeParse(raw);
  if (!parsed.success) throw new UserFacingError(`filter_json doesn't fit: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const f = { ...parsed.data };
  const dropped: string[] = [];
  const known = new Map(c.tags.map((t) => [t.toLowerCase(), t]));
  for (const k of ["tagsAll", "tagsAny", "tagsNone"] as const) {
    if (!f[k]) continue;
    f[k] = f[k]!.flatMap((t) => {
      const hit = known.get(t.toLowerCase());
      if (!hit) dropped.push(t);
      return hit ? [hit] : [];
    });
  }
  if (f.owner && f.owner !== "none" && !c.people.some((p) => p.id === f.owner)) throw new UserFacingError(`owner ${f.owner} isn't one of the people listed`);
  for (const cond of f.fields ?? []) {
    const custom = c.fields.find((x) => x.key === cond.key);
    const type = cond.key === "lead_score" ? "lead_score" : custom?.type;
    if (!custom && !(cond.key in STANDARD_FILTER_FIELDS)) throw new UserFacingError(`field "${cond.key}" isn't one of the fields listed`);
    if (!fieldOpsFor(type).includes(cond.op)) throw new UserFacingError(`"${cond.op}" can't be used on ${cond.key}`);
    if (VALUELESS_OPS.includes(cond.op)) cond.value = "";
    else if (!cond.value) throw new UserFacingError(`${cond.key} ${cond.op} needs a value`);
    else if ((cond.op === "before" || cond.op === "after") && !dateCompareKind(cond.value)) throw new UserFacingError(`${cond.key} ${cond.op} needs a date like 2026-12-31`);
    else if ((cond.op === "gt" || cond.op === "lt") && !isNumberValue(cond.value)) throw new UserFacingError(`${cond.key} ${cond.op} needs a number`);
  }
  if (f.deal) {
    const p = f.deal.pipelineId ? c.pipelines.find((x) => x.id === f.deal!.pipelineId) : null;
    if (f.deal.pipelineId && !p) throw new UserFacingError("deal.pipelineId isn't one of the pipelines listed");
    if (f.deal.stageId) {
      const owner = c.pipelines.find((x) => x.stages.some((s) => s.id === f.deal!.stageId));
      if (!owner || (p && owner.id !== p.id)) throw new UserFacingError("deal.stageId isn't a stage of that pipeline");
      f.deal.pipelineId = owner.id;
    }
    if (f.deal.status && !DEAL_STATUSES.includes(f.deal.status)) throw new UserFacingError("deal.status isn't valid");
    if (!c.pipelines.length) delete f.deal;
  }
  return { filter: cleanFilter(f), dropped };
}

const aiSchema = z.object({ filter_json: z.string().max(8000), note: z.string().max(500) });

/**
 * Loads the client's AI key and what the person can see (tags, fields, people, pipelines; RLS decides), asks their AI
 * outside any transaction (a second try if the answer doesn't fit), then records the usage. Returns the filters.
 */
export async function findContactsWithAi(run: Runner, scope: Scope, text: string, deps: ContactFilterAiDeps = {}) {
  const ask = findWithAiInput.parse(text ?? "");
  const today = deps.today ?? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const { credential, ctx } = await run(async (tx) => {
    let prepared;
    try {
      prepared = await prepareAiRequest(tx, scope);
    } catch (error) {
      if (isPermissionDenied(error)) throw new UserFacingError("Find with AI uses the account's AI key, which needs access to Funnels & Websites. Ask an admin.");
      throw error;
    }
    const [tags, fields, people, pipelines] = await oneByOne(
      () => listTags(tx, scope.subAccountId),
      () => listCustomFields(tx, scope.subAccountId),
      () => listAccountPeople(tx, scope.agencyId, scope.subAccountId),
      () => listPipelinesWithStages(tx, scope.subAccountId),
    );
    const context: FilterAiContext = {
      tags: tags.slice(0, MAX_TAGS).map((t) => t.tag),
      fields: fields.map((f) => ({ key: f.key, label: f.label, type: f.type })),
      people: people.map((p) => ({ id: p.userId, name: p.name })),
      pipelines,
      today,
    };
    return { credential: prepared.credential, ctx: context };
  });
  const ai = deps.ai ? deps.ai(credential) : createAiClient(credential);
  let problem: string | undefined;
  let result: { filter: ContactFilter; dropped: string[] } | null = null;
  let note = "";
  let inputTokens = 0;
  let outputTokens = 0;
  for (let attempt = 0; attempt < 2 && !result; attempt++) {
    const { system, prompt } = filterAiPrompt(ctx, ask, problem);
    const out = await ai.generate({ system, prompt, schema: aiSchema, name: "contact_filter" });
    inputTokens += out.inputTokens;
    outputTokens += out.outputTokens;
    note = out.data.note.trim();
    try {
      result = checkAiFilter(out.data.filter_json, ctx);
    } catch (error) {
      if (!(error instanceof UserFacingError)) throw error;
      problem = error.message;
    }
  }
  await run((tx) => recordAiUsage(tx, scope, { provider: ai.provider, model: ai.model, feature: "contact_filter", inputTokens, outputTokens }));
  if (!result) throw new UserFacingError(`The AI's filters didn't pass the checks (${problem}). Try saying it another way.`);
  if (isEmptyFilter(result.filter)) throw new UserFacingError(`The AI couldn't turn that into filters${result.dropped.length ? ` (no tag called ${result.dropped.map((t) => `"${t}"`).join(", ")})` : ""}. Try naming a tag, a field, a date or a pipeline.`);
  const droppedNote = result.dropped.length ? ` Left out unknown tag${result.dropped.length > 1 ? "s" : ""}: ${result.dropped.join(", ")}.` : "";
  return { filter: result.filter, note: `${note}${droppedNote}`.trim() };
}
