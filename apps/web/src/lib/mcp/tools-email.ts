import "server-only";
import {
  blockEmailDesignSchema,
  canManage,
  checkExitGoals,
  checkTrigger,
  checkWorkflowSteps,
  createWorkflow,
  deleteEmailTemplate,
  duplicateEmailTemplate,
  deleteScoreRule,
  designBody,
  emailSteps,
  getEmailTemplate,
  getWorkflow,
  isHtmlDesign,
  listEmailTemplates,
  listScoreRules,
  regenerateInboundKey,
  saveEmailTemplate,
  saveScoreRule,
  SCORE_EVENTS,
  setScoreRuleOn,
  saveWorkflow,
  STEP_TYPES,
  stepReference,
  TRIGGER_EXAMPLES,
  UserFacingError,
  updateWorkflowStep,
  visibleModules,
  workflowInboundInfo,
  type EmailDesign,
  type ScoreEvent,
  type WorkflowStep,
} from "@asr/core";
import { z } from "zod";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Email templates and email sequences (automations) for AI tools: design emails as blocks or custom
 * HTML, then build a sequence (trigger, emails, waits) end to end. Everything runs as the signed-in
 * person, so row-level security decides what they may change; sequences are saved as drafts.
 */

const blocksArg = blockEmailDesignSchema.describe(
  "A block design: { brandColor '#rrggbb', background '#rrggbb', preheader, blocks: [{ id, type: heading|text|button|image|imagetext|divider|spacer|video|social|countdown|product|coupon, … }] }. " +
    "heading { text, size large|medium|small, align }, text { text (**bold**, *italic*, [label](https://…)), align }, button { label, url, color?, align }, image { src https://…, alt, link, width 10-100, align }, imagetext { src, alt, imageSide left|right, heading, text, buttonLabel, buttonUrl }: a picture beside text (stacks on phones), spacer { height }, video { url, thumbnail? (empty = the YouTube video's picture), caption, align }, social { links: [{ network facebook|instagram|youtube|linkedin|x|whatsapp|telegram|website, url }] (up to 8), align }, product { productId?, src? (picture), name, price (as text, e.g. '₹1,999'), description, buttonLabel (default 'Buy now'), url (its checkout link) }: a product card, coupon { heading, code, text, buttonLabel?, url?, color? }: a coupon code in a dashed box, countdown { endsAt 'YYYY-MM-DDTHH:mm', timeZone (default Asia/Kolkata), color?, endedText (shown once it's over) }: a live timer picture.",
);
const designArgs = {
  html: z.string().max(100_000).optional().describe("Custom HTML (a full document or a fragment). Use tables and inline styles. Scripts, forms and event handlers are removed when saved."),
  blocks: blocksArg.optional(),
  preheader: z.string().max(200).optional().describe("Preview text shown next to the subject in the inbox"),
};

function designFrom(a: { html?: string; blocks?: z.infer<typeof blockEmailDesignSchema>; preheader?: string }): EmailDesign | null {
  if (a.html !== undefined && a.blocks) throw new UserFacingError("Pass either html or blocks, not both.");
  if (a.html !== undefined) return { version: 1, kind: "html", html: a.html, preheader: a.preheader ?? "" };
  if (a.blocks) return { ...a.blocks, ...(a.preheader !== undefined ? { preheader: a.preheader } : {}) };
  return null;
}

const describeDesign = (d: EmailDesign) => (isHtmlDesign(d) ? { kind: "html" as const, html: d.html, preheader: d.preheader } : { kind: "blocks" as const, ...d });

const stepArg = z
  .object({
    type: z.string().describe(`Step type: ${Object.keys(STEP_TYPES).join(", ")}`),
    id: z.string().max(40).optional(),
    amount: z.number().int().min(0).max(365).optional().describe("wait / wait_event: how many"),
    unit: z.enum(["minutes", "hours", "days"]).optional().describe("wait / wait_event: minutes, hours or days"),
    subject: z.string().max(200).optional().describe("send_email: the subject (merge tags allowed). Defaults to the template's subject."),
    template_id: z.uuid().optional().describe("send_email: copy this email template's design (and subject)"),
    html: z.string().max(100_000).optional().describe("send_email: custom HTML"),
    blocks: blocksArg.optional().describe("send_email: a block design"),
    text: z.string().max(10_000).optional().describe("send_email: a plain-text email instead of a design"),
    preheader: z.string().max(200).optional().describe("send_email: the inbox preview text"),
  })
  .passthrough();

type StepIn = z.infer<typeof stepArg>;

/** A plain-text email with preview text: a simple text design, so the preview shows. */
const textDesign = (text: string, preheader: string): EmailDesign => ({
  version: 1,
  brandColor: "#4f46e5",
  background: "#ffffff",
  preheader,
  blocks: text.split(/\n{2,}/).map((p, i) => ({ id: `t${i + 1}`, type: "text" as const, text: p.trim(), align: "left" as const })),
});

/** A "Send email" step with only what was passed changed: its content (one of template, html, blocks or text), preview text or subject. */
function mergeEmailStep(step: Extract<WorkflowStep, { type: "send_email" }>, changes: Record<string, unknown>, template: { id: string; design: EmailDesign } | null): Record<string, unknown> {
  const { template_id: _t, html, blocks, text: plain, body, preheader, design: raw, ...rest } = changes as Partial<StepIn> & { body?: unknown; design?: unknown };
  if (raw !== undefined) throw new UserFacingError("Pass the email's new content as html, blocks, text or template_id, not design.");
  const text = plain ?? (typeof body === "string" ? body : undefined);
  if ([template, html, blocks, text].filter((x) => x !== undefined && x !== null).length > 1) throw new UserFacingError("Pass one of template_id, html, blocks or text.");
  if (text !== undefined && !text.trim()) throw new UserFacingError("The email's text can't be empty.");
  const preview = preheader ?? step.design?.preheader ?? "";
  let design = step.design ?? null;
  if (template) design = preheader === undefined ? template.design : { ...template.design, preheader };
  else if (html !== undefined) design = { version: 1, kind: "html", html, preheader: preview };
  else if (blocks) design = { ...blocks, preheader: preheader ?? (blocks.preheader || preview) };
  else if (text !== undefined) design = preview ? textDesign(text, preview) : null;
  else if (preheader !== undefined) design = design ? { ...design, preheader } : preheader ? textDesign(step.body, preheader) : null;
  const content = template || html !== undefined || blocks || text !== undefined || preheader !== undefined;
  return { ...step, ...rest, ...(content ? { design, body: design ? designBody(design) : (text ?? step.body) } : {}), ...(template ? { templateId: template.id } : {}) };
}

/**
 * Turns the simple step shape (send_email from template_id / html / blocks / text with an optional
 * preheader; If / else branches the same) into stored steps, then checks every step (checkWorkflowSteps):
 * an error names the step, its type and the field.
 */
async function toSteps(ctx: McpCtx, subAccountId: string, steps: StepIn[], timezone?: string | null) {
  let n = 0;
  const build = async (s: StepIn): Promise<Record<string, unknown>> => {
    n += 1;
    const id = s.id || `s${n}_${Math.random().toString(36).slice(2, 7)}`;
    const { template_id, html, blocks, text, preheader, ...rest } = s;
    if (s.type === "send_email") {
      let subject = s.subject ?? "";
      let design: EmailDesign | null = null;
      if ([template_id, html, blocks].filter((x) => x !== undefined).length > 1) throw new UserFacingError(`Step ${n} (send_email): pass one of template_id, html, blocks or text.`);
      if (template_id) {
        const t = await ctx.as((tx) => getEmailTemplate(tx, subAccountId, template_id));
        if (!t) throw new UserFacingError(`Step ${n} (send_email): no email template with id ${template_id}.`);
        design = t.design;
        subject = subject || t.subject;
      } else if (html !== undefined) {
        design = { version: 1, kind: "html", html, preheader: preheader ?? "" };
      } else if (blocks) {
        design = blocks;
      } else if (text?.trim() && preheader) {
        // A plain-text email with preview text: sent as a simple text design so the preview shows.
        design = textDesign(text, preheader);
      }
      if (design && preheader !== undefined) design = { ...design, preheader };
      if (!design && !text?.trim()) throw new UserFacingError(`Step ${n} (send_email): pass template_id, html, blocks or text.`);
      // The template it started from: "Email opened or link clicked" triggers can pick emails by template.
      const kept = (rest as Record<string, unknown>).templateId;
      const templateId = template_id ?? (typeof kept === "string" ? kept : null);
      return { id, type: "send_email", subject, body: design ? designBody(design) : text!, design, templateId };
    }
    if (s.type === "wait") return { ...rest, id, amount: s.amount ?? 1, unit: s.unit ?? "days" };
    if (s.type === "if_else") {
      const r = rest as { yes?: StepIn[]; no?: StepIn[]; branches?: (Record<string, unknown> & { steps?: StepIn[] })[] };
      const yes = [];
      for (const x of r.yes ?? []) yes.push(await build(x));
      const branches = [];
      for (const [k, b] of (r.branches ?? []).entries()) {
        const bs = [];
        for (const x of b.steps ?? []) bs.push(await build(x));
        branches.push({ ...b, id: typeof b.id === "string" && b.id ? b.id : `${id}_b${k + 1}`, steps: bs });
      }
      const no = [];
      for (const x of r.no ?? []) no.push(await build(x));
      return { ...rest, id, yes, branches, no };
    }
    // "On the day of": on the account's clock unless the step says otherwise, as in the builder.
    if (s.type === "wait_event" && timezone) return { timezone, ...rest, id };
    // Any other step: as the app stores it (checked below).
    return { ...rest, id };
  };
  const built = [];
  for (const s of steps) built.push(await build(s));
  return checkWorkflowSteps(built);
}

/**
 * "Email opened or link clicked" (email_event) from AI tools: which email can be given as workflowId + stepId, or
 * workflowId + emailNumber (the Nth "Send email" step: email N of a sequence), templateId or broadcastId; source is
 * inferred when left out. Checks the ids belong to the account so a wrong one fails here, not silently later.
 */
async function resolveEmailTrigger(ctx: McpCtx, sub: string, raw: Record<string, unknown>, self?: { id: string; steps: unknown[] }) {
  if (raw.type !== "email_event") return raw;
  const r: Record<string, unknown> = { ...raw };
  const str = (k: string) => (typeof r[k] === "string" && r[k] ? (r[k] as string) : null);
  if (!r.source) r.source = str("workflowId") ? "workflow" : str("templateId") ? "template" : str("broadcastId") ? "broadcast" : "any";
  if (r.source === "workflow") {
    const wid = str("workflowId");
    if (!wid) throw new UserFacingError("Trigger (email_event): pass workflowId, the automation whose email counts (list_workflows), with stepId or emailNumber for one email.");
    const steps = self && wid === self.id ? self.steps : (await ctx.as((tx) => getWorkflow(tx, sub, wid)))?.steps;
    if (!steps) throw new UserFacingError(`Trigger (email_event): no automation with id ${wid} in this account.`);
    const emails = emailSteps(steps);
    if (r.emailNumber !== undefined && r.emailNumber !== null) {
      const n = Number(r.emailNumber);
      if (!Number.isInteger(n) || n < 1 || n > emails.length) throw new UserFacingError(`Trigger (email_event): emailNumber ${String(r.emailNumber)} doesn't exist; that automation has ${emails.length} "Send email" step(s): ${emails.map((e) => e.label).join("; ") || "none"}.`);
      r.stepId = emails[n - 1]!.stepId;
    }
    if (str("stepId") && !emails.some((e) => e.stepId === r.stepId)) throw new UserFacingError(`Trigger (email_event): that automation has no "Send email" step with id ${String(r.stepId)}. Its emails: ${emails.map((e) => `${e.stepId} (${e.label})`).join("; ") || "none"}.`);
  }
  if (r.source === "template") {
    const tid = str("templateId");
    if (!tid) throw new UserFacingError("Trigger (email_event): pass templateId (list_email_templates).");
    if (!(await ctx.as((tx) => getEmailTemplate(tx, sub, tid)))) throw new UserFacingError(`Trigger (email_event): no email template with id ${tid}.`);
  }
  delete r.emailNumber;
  return r;
}

export function emailTools(tool: ToolFn, ctx: McpCtx) {
  const editor = async (subAccountId?: string) => {
    const a = await ctx.account(subAccountId);
    if (!canManage(a.level) || !visibleModules(a.level, a.modules).some((m) => m.key === "automations")) throw new UserFacingError("Only admins with Automations can build email sequences in this client account.");
    return a;
  };

  // ── Email templates ──
  tool("list_email_templates", "Saved email templates (block designs or custom HTML) that broadcasts and automation emails start from.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    const rows = await ctx.as((tx) => listEmailTemplates(tx, a.scope.subAccountId));
    return rows.map((t) => ({ id: t.id, name: t.name, subject: t.subject, kind: isHtmlDesign(t.design) ? "html" : "blocks", updated_at: iso(t.updatedAt), url: `${ctx.origin}/s/${a.scope.subAccountId}/broadcasts/templates/${t.id}` }));
  }, { readOnly: true });

  tool("get_email_template", "One email template with its full design (blocks, or the custom HTML).", { ...subArg, template_id: z.uuid() }, async ({ sub_account_id, template_id }) => {
    const a = await ctx.account(sub_account_id);
    const t = await ctx.as((tx) => getEmailTemplate(tx, a.scope.subAccountId, template_id));
    if (!t) throw new UserFacingError("No email template with that id.");
    return { id: t.id, name: t.name, subject: t.subject, design: describeDesign(t.design), updated_at: iso(t.updatedAt) };
  }, { readOnly: true });

  tool(
    "create_email_template",
    "Save a new email template: pass html (custom HTML) or blocks (a block design). Merge tags like {{contact.first_name | there}} and {{trigger_link.slug}} work anywhere. An unsubscribe footer is added when it's sent.",
    { ...subArg, name: z.string().min(1).max(120), subject: z.string().max(300).default(""), ...designArgs },
    async ({ sub_account_id, name, subject, ...d }) => {
      const a = await ctx.account(sub_account_id);
      const design = designFrom(d);
      if (!design) throw new UserFacingError("Pass html or blocks.");
      const id = await ctx.as((tx) => saveEmailTemplate(tx, a.scope, { name, subject, design }));
      return { id, url: `${ctx.origin}/s/${a.scope.subAccountId}/broadcasts/templates/${id}` };
    },
  );

  tool(
    "update_email_template",
    "Change an email template. Only what you pass changes; html or blocks replace the whole design. Emails already set up from it keep their own copy.",
    { ...subArg, template_id: z.uuid(), name: z.string().min(1).max(120).optional(), subject: z.string().max(300).optional(), ...designArgs },
    async ({ sub_account_id, template_id, name, subject, ...d }) => {
      const a = await ctx.account(sub_account_id);
      const current = await ctx.as((tx) => getEmailTemplate(tx, a.scope.subAccountId, template_id));
      if (!current) throw new UserFacingError("No email template with that id.");
      const replaced = designFrom(d);
      const design = replaced ?? (d.preheader !== undefined ? { ...current.design, preheader: d.preheader } : current.design);
      await ctx.as((tx) => saveEmailTemplate(tx, a.scope, { id: template_id, name: name ?? current.name, subject: subject ?? current.subject, design }));
      return { ok: true, id: template_id };
    },
  );

  /** The template library's check: Conversations or Automations turned on for this person (the database checks who may write). */
  const sender = async (subAccountId?: string) => {
    const a = await ctx.account(subAccountId);
    if (!visibleModules(a.level, a.modules).some((m) => m.key === "conversations" || m.key === "automations")) throw new UserFacingError("Email templates need Conversations or Automations in this client account.");
    return a;
  };

  tool(
    "duplicate_email_template",
    "Copy an email template (named \"<name> (copy)\"). Returns the copy's id.",
    { ...subArg, template_id: z.uuid() },
    async ({ sub_account_id, template_id }) => {
      const a = await sender(sub_account_id);
      const id = await ctx.as((tx) => duplicateEmailTemplate(tx, { ...a.scope, userId: ctx.userId }, template_id));
      return { id, url: `${ctx.origin}/s/${a.scope.subAccountId}/broadcasts/templates/${id}` };
    },
  );

  tool(
    "delete_email_template",
    "Delete an email template. Broadcasts and automation emails already made from it keep their own copy. Ask the user first.",
    { ...subArg, template_id: z.uuid() },
    async ({ sub_account_id, template_id }) => {
      const a = await sender(sub_account_id);
      await ctx.as((tx) => deleteEmailTemplate(tx, a.scope.subAccountId, template_id));
      return { ok: true };
    },
    { destructive: true },
  );

  // ── Workflows (automations, email sequences) ──
  const sequenceArgs = {
    trigger: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        `What starts it (default: any form submitted). Examples: ${TRIGGER_EXAMPLES.map((t) => JSON.stringify(t)).join(", ")}. Empty id lists mean any. To change which forms start it (e.g. a funnel template's automation still on the template's opt-in form): { "type": "form_submitted", "formIds": ["<form id>", …] } (get_workflow shows the current trigger; add_form_to_funnel does this for a funnel's form automations). "Email opened or link clicked" (email_event, first open / first click of each email) can pick which email: { "type": "email_event", "event": "opened", "workflowId": "<automation id>", "emailNumber": 2 } (email 2 of that sequence: its 2nd send_email step; or "stepId" for a step id from get_workflow; neither = any of its emails), { "type": "email_event", "event": "clicked", "templateId": "<email template id>" } (emails started from that template: send_email steps with template_id, broadcasts started from it), { "type": "email_event", "broadcastId": "<broadcast id>" }, or { "type": "email_event", "source": "broadcast" } for any broadcast; "source" (any, broadcast, workflow, template) is inferred from the id you pass. event can also be "bounced" (hard bounce), "complained" (marked as spam) or "unsubscribed" (unsubscribe link; source any only).`,
      ),
    steps: z
      .array(stepArg)
      .max(50)
      .optional()
      .describe(`In order; replaces all steps. Every step type with an example and its fields:\n${stepReference()}`),
    exit_on: z.array(z.record(z.string(), z.unknown())).max(10).optional().describe("Goals that take a contact out early, e.g. [{ type: 'order_paid' }, { type: 'replied' }, { type: 'tag_added', tag: 'buyer' }]"),
    allow_reentry: z.boolean().optional().describe("Whether a contact can go through it more than once (default true). false: a contact who already went through it once, whatever the outcome, isn't started again (test runs don't count)."),
    send_window: z
      .object({ days: z.array(z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"])).min(1).max(7), from: z.string().default("09:00"), to: z.string().default("18:00") })
      .nullable()
      .optional()
      .describe("Time window: its email and WhatsApp steps only send on these days between from and to ('HH:MM'; to may be '24:00') in the client account's time zone; a message reached outside it waits until the window opens. null: any time (the default)."),
  };
  /** The "Inbound webhook" trigger's URL, for the results below (null for other triggers). */
  const webhookUrl = async (sub: string, id: string, type: string) => {
    if (type !== "inbound_webhook") return {};
    const info = await ctx.as((tx) => workflowInboundInfo(tx, sub, id));
    return info?.key ? { webhook_url: `${ctx.origin}/api/hooks/workflows/${info.key}`, webhook_note: "POST JSON or form fields with an email or phone; fields become {{webhook.<field>}} in the steps. Keep the URL private." } : {};
  };
  type SeqArgs = { sub_account_id?: string; trigger?: Record<string, unknown>; steps?: StepIn[]; exit_on?: Record<string, unknown>[]; allow_reentry?: boolean; send_window?: { days: ("mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun")[]; from: string; to: string } | null };

  const createRun = async ({ sub_account_id, name, trigger, steps, exit_on, allow_reentry, send_window }: SeqArgs & { name: string }) => {
    const a = await editor(sub_account_id);
    const sub = a.scope.subAccountId;
    const stored = await toSteps(ctx, sub, steps ?? [], a.subAccount?.timezone);
    const t = checkTrigger(await resolveEmailTrigger(ctx, sub, trigger ?? { type: "form_submitted" }));
    const goals = checkExitGoals(exit_on ?? []);
    const id = await ctx.as(async (tx) => {
      const wid = await createWorkflow(tx, a.scope, name);
      await saveWorkflow(tx, sub, wid, { name, trigger: t, steps: stored, exitOn: goals, allowReentry: allow_reentry, sendWindow: send_window });
      return wid;
    });
    return { id, status: "draft", steps: stored.length, url: `${ctx.origin}/s/${sub}/automations/${id}`, ...(await webhookUrl(sub, id, t.type)), next: "Review it, then turn it on with set_workflow_status (ask the user first)." };
  };
  const updateRun = async ({ sub_account_id, workflow_id, name, trigger, steps, exit_on, allow_reentry, send_window }: SeqArgs & { workflow_id: string; name?: string }) => {
    const a = await editor(sub_account_id);
    const sub = a.scope.subAccountId;
    const wf = await ctx.as((tx) => getWorkflow(tx, sub, workflow_id));
    if (!wf) throw new UserFacingError("No workflow with that id.");
    const stored = steps ? await toSteps(ctx, sub, steps, a.subAccount?.timezone) : wf.steps;
    const t = trigger ? checkTrigger(await resolveEmailTrigger(ctx, sub, trigger, { id: workflow_id, steps: stored })) : wf.trigger;
    const goals = exit_on ? checkExitGoals(exit_on) : wf.exitOn;
    await ctx.as((tx) => saveWorkflow(tx, sub, workflow_id, { name: name ?? wf.name, trigger: t, steps: stored, exitOn: goals, allowReentry: allow_reentry, sendWindow: send_window }));
    return { ok: true, id: workflow_id, status: wf.status, steps: stored.length, url: `${ctx.origin}/s/${sub}/automations/${workflow_id}`, ...(await webhookUrl(sub, workflow_id, t.type)) };
  };

  /** Changes one step; the rest of the automation is saved as it was (updateWorkflowStep). */
  const updateStepRun = async ({ sub_account_id, workflow_id, step_id, changes }: { sub_account_id?: string; workflow_id: string; step_id: string; changes: Partial<StepIn> }) => {
    const a = await editor(sub_account_id);
    const sub = a.scope.subAccountId;
    const given = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined)) as Partial<StepIn> & Record<string, unknown>;
    if (given.id !== undefined && given.id !== step_id) throw new UserFacingError("A step's id can't change: other steps and triggers point at it.");
    delete given.id;
    if (!Object.keys(given).length) throw new UserFacingError("Pass the fields to change in changes, e.g. { \"subject\": \"New subject\" }.");
    let template: { id: string; design: EmailDesign } | null = null;
    if (given.template_id) {
      const t = await ctx.as((tx) => getEmailTemplate(tx, sub, given.template_id!));
      if (!t) throw new UserFacingError(`No email template with id ${given.template_id}.`);
      template = { id: t.id, design: t.design };
    }
    // New steps for an If / else branch come in the same simple shape as create_workflow's.
    const lists = ["yes", "no", "branches"].filter((k) => given[k] !== undefined);
    if (lists.length) {
      const [built] = await toSteps(ctx, sub, [{ condition: "booked", ...Object.fromEntries(lists.map((k) => [k, given[k]])), id: step_id, type: "if_else" } as StepIn], a.subAccount?.timezone);
      for (const k of lists) given[k] = (built as unknown as Record<string, unknown>)[k];
    }
    const saved = await ctx.as((tx) =>
      updateWorkflowStep(tx, sub, workflow_id, step_id, (step) => {
        if (step.type === "send_email") return mergeEmailStep(step, given, template);
        return { ...step, ...given };
      }),
    );
    if (!saved) throw new UserFacingError("No workflow with that id.");
    const { workflow, step, warning } = saved;
    return { ok: true, id: workflow_id, status: workflow.status, steps: workflow.steps.length, step: { id: step.id, type: step.type }, changed: Object.keys(given), ...(warning ? { warning } : {}), url: `${ctx.origin}/s/${sub}/automations/${workflow_id}` };
  };

  const createDescription =
    "Create an automation (workflow) in one go: name, trigger, steps (emails from a template, custom HTML, blocks or plain text with a preheader; WhatsApp through QR or the Cloud API with templates; tags, waits, If / else, deals, webhooks, Meta events…) and exit goals. Every step is checked and errors name the step and field. It's saved as a draft; turn it on with set_workflow_status after the user agrees.";
  const updateDescription =
    "Change an automation's name, trigger, steps (replaces all of them), exit goals, allow_reentry or send_window; only what you pass changes. Read it first with get_workflow; to change just one step use update_workflow_step. Changes to an active workflow apply to contacts as they reach each step.";
  tool("create_workflow", createDescription, { ...subArg, name: z.string().min(1).max(120), ...sequenceArgs }, createRun);
  tool("update_workflow", updateDescription, { ...subArg, workflow_id: z.uuid(), name: z.string().min(1).max(120).optional(), ...sequenceArgs }, updateRun);
  tool(
    "update_workflow_step",
    "Change one step of an automation (also inside an If / else) without sending the others: only the fields in changes are changed, and every other step, the trigger and the settings stay exactly as they are. Get step ids from get_workflow. Safer than update_workflow for a small edit, e.g. one email's subject or one wait. The step's type and id can't change. Changes to an active workflow apply to contacts as they reach the step.",
    {
      ...subArg,
      workflow_id: z.uuid(),
      step_id: z.string().min(1).max(40).describe("The step's id (get_workflow)"),
      changes: stepArg
        .partial()
        .passthrough()
        .describe(
          'Only the fields to change, named as in create_workflow\'s steps, e.g. { "subject": "New subject" }, { "amount": 3, "unit": "days" } or { "tag": "vip" }. send_email: one of template_id, html, blocks or text replaces the content (the subject and preview text stay unless passed); preheader alone changes only the preview text. if_else: yes, no or branches replaces that whole list; to change one step inside it, pass that step\'s own id as step_id instead.',
        ),
    },
    updateStepRun,
  );
  // Earlier names, kept for apps that use them.
  tool("create_email_sequence", `${createDescription} (Same as create_workflow.)`, { ...subArg, name: z.string().min(1).max(120), ...sequenceArgs }, createRun);
  tool("update_email_sequence", `${updateDescription} (Same as update_workflow.)`, { ...subArg, workflow_id: z.uuid(), name: z.string().min(1).max(120).optional(), ...sequenceArgs }, updateRun);

  // ── Lead scoring rules (docs/CONTACTS.md "Scoring rules"): each is an automation in the "Lead scoring" folder ──
  const scoreEvents = Object.keys(SCORE_EVENTS) as [ScoreEvent, ...ScoreEvent[]];
  const eventHelp = Object.entries(SCORE_EVENTS)
    .map(([k, v]) => `${k} (${v.label}${v.ref ? `; ref: ${v.ref === "tag" ? "the tag, required" : `a ${v.ref} id or empty for any`}` : ""})`)
    .join(", ");
  const rulesUrl = (sub: string) => `${ctx.origin}/s/${sub}/automations/lead-scoring`;
  /** Only rules: these tools never change or delete an ordinary automation. */
  const assertRule = async (sub: string, ruleId: string) => {
    const { rules } = await ctx.as((tx) => listScoreRules(tx, sub));
    if (!rules.some((r) => r.id === ruleId)) throw new UserFacingError("No lead scoring rule with that id (list_lead_scoring_rules shows them; other automations change with update_workflow).");
  };
  tool(
    "list_lead_scoring_rules",
    "The account's lead scoring rules (\"when a contact does X, ± N points\"): event, ref (the form / calendar / product / page / link / webinar / course id or the tag; empty = any), points and on / off. Automations in the Lead scoring folder that were edited into something else are listed under other.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      const { rules, other } = await ctx.as((tx) => listScoreRules(tx, a.scope.subAccountId));
      return { rules: rules.map((r) => ({ ...r, on: r.status === "active" })), other, events: SCORE_EVENTS, url: rulesUrl(a.scope.subAccountId) };
    },
    { readOnly: true },
  );
  tool(
    "save_lead_scoring_rule",
    `Add a lead scoring rule, or change one (rule_id). It's turned on straight away (admins with Automations only). Events: ${eventHelp}. Points: a whole number from -1000 to 1000, not 0 (negative takes points away). The lead score drives the "Lead score reached" trigger, If / else and contact filters.`,
    {
      ...subArg,
      rule_id: z.uuid().optional().describe("The rule to change (from list_lead_scoring_rules); leave out to add one"),
      event: z.enum(scoreEvents),
      ref: z.string().max(60).optional().describe("The form / calendar / product / page / trigger link / webinar / course id, or the tag for tag_added; empty or left out = any"),
      ref_label: z.string().max(80).optional().describe("What the ref is called (e.g. the form's name), used in the rule's name"),
      points: z.number().int().min(-1000).max(1000),
    },
    async ({ sub_account_id, rule_id, event, ref, ref_label, points }) => {
      const a = await editor(sub_account_id);
      if (rule_id) await assertRule(a.scope.subAccountId, rule_id);
      const id = await ctx.as((tx) => saveScoreRule(tx, a.scope, rule_id ?? null, { event, ref: ref ?? "", refLabel: ref_label ?? "", points }));
      return { id, on: true, url: rulesUrl(a.scope.subAccountId) };
    },
  );
  tool(
    "set_lead_scoring_rule_status",
    "Turn a lead scoring rule on or off (admins with Automations only). Off: it stops changing scores; points already given stay.",
    { ...subArg, rule_id: z.uuid(), on: z.boolean() },
    async ({ sub_account_id, rule_id, on }) => {
      const a = await editor(sub_account_id);
      await assertRule(a.scope.subAccountId, rule_id);
      await ctx.as((tx) => setScoreRuleOn(tx, a.scope.subAccountId, rule_id, on));
      return { ok: true, on };
    },
  );
  tool(
    "delete_lead_scoring_rule",
    "Delete a lead scoring rule (admins with Automations only). Points it already gave stay on the contacts. Ask the user first.",
    { ...subArg, rule_id: z.uuid() },
    async ({ sub_account_id, rule_id }) => {
      const a = await editor(sub_account_id);
      await assertRule(a.scope.subAccountId, rule_id);
      await ctx.as((tx) => deleteScoreRule(tx, a.scope.subAccountId, rule_id));
      return { ok: true };
    },
    { destructive: true },
  );
}
