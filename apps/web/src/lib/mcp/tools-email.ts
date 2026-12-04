import "server-only";
import {
  blockEmailDesignSchema,
  canManage,
  createWorkflow,
  designBody,
  getEmailTemplate,
  getWorkflow,
  isHtmlDesign,
  listEmailTemplates,
  saveEmailTemplate,
  saveWorkflow,
  STEP_TYPES,
  UserFacingError,
  visibleModules,
  type EmailDesign,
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
  "A block design: { brandColor '#rrggbb', background '#rrggbb', preheader, blocks: [{ id, type: heading|text|button|image|divider|spacer, … }] }. " +
    "heading { text, size large|medium|small, align }, text { text (**bold**, *italic*, [label](https://…)), align }, button { label, url, color?, align }, image { src https://…, alt, link, width 10-100, align }, spacer { height }.",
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
    type: z.string().describe(`wait, send_email, or any other step type (${Object.keys(STEP_TYPES).join(", ")})`),
    id: z.string().max(40).optional(),
    amount: z.number().int().min(1).max(365).optional().describe("wait: how many"),
    unit: z.enum(["minutes", "hours", "days"]).optional().describe("wait: minutes, hours or days"),
    subject: z.string().max(200).optional().describe("send_email: the subject (merge tags allowed). Defaults to the template's subject."),
    template_id: z.uuid().optional().describe("send_email: copy this email template's design (and subject)"),
    html: z.string().max(100_000).optional().describe("send_email: custom HTML"),
    text: z.string().max(10_000).optional().describe("send_email: a plain-text email instead of a design"),
    preheader: z.string().max(200).optional(),
  })
  .passthrough();

type StepIn = z.infer<typeof stepArg>;

/** Turns the simple step shape (template_id / html / text, wait amount + unit) into stored workflow steps. */
async function toSteps(ctx: McpCtx, subAccountId: string, steps: StepIn[]): Promise<WorkflowStep[]> {
  const out: WorkflowStep[] = [];
  let n = 0;
  for (const s of steps) {
    n += 1;
    const id = s.id || `s${n}_${Math.random().toString(36).slice(2, 7)}`;
    if (s.type === "wait") {
      out.push({ id, type: "wait", amount: s.amount ?? 1, unit: s.unit ?? "days" });
      continue;
    }
    if (s.type === "send_email") {
      let subject = s.subject ?? "";
      let design: EmailDesign | null = null;
      if (s.template_id) {
        const t = await ctx.as((tx) => getEmailTemplate(tx, subAccountId, s.template_id!));
        if (!t) throw new UserFacingError(`No email template with id ${s.template_id}.`);
        design = t.design;
        subject = subject || t.subject;
      } else if (s.html !== undefined) {
        design = { version: 1, kind: "html", html: s.html, preheader: s.preheader ?? "" };
      }
      if (design && s.preheader !== undefined) design = { ...design, preheader: s.preheader };
      if (!design && !s.text?.trim()) throw new UserFacingError(`Step ${n} (send_email) needs template_id, html or text.`);
      out.push({ id, type: "send_email", subject, body: design ? designBody(design) : s.text!, design });
      continue;
    }
    // Any other step: passed through as the app stores it (checked when the workflow is saved).
    const { template_id: _t, html: _h, text: _x, preheader: _p, ...rest } = s;
    out.push({ ...rest, id } as unknown as WorkflowStep);
  }
  return out;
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

  // ── Sequences (automations) ──
  const sequenceArgs = {
    trigger: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        "What starts it, e.g. { type: 'form_submitted', formIds: ['<form id>'] }, { type: 'tag_added', tag: 'lead' }, { type: 'contact_created' }, { type: 'order_paid', productIds: [] }, { type: 'appointment_booked', calendarIds: [] }, { type: 'webinar_registered', webinarIds: [] }. Empty id lists mean any.",
      ),
    steps: z
      .array(stepArg)
      .max(50)
      .optional()
      .describe("In order. { type: 'send_email', template_id | html | text, subject? }, { type: 'wait', amount, unit: 'minutes'|'hours'|'days' }, or other step types as get_workflow shows them. Replaces all steps."),
    exit_on: z.array(z.record(z.string(), z.unknown())).max(10).optional().describe("Goals that take a contact out early, e.g. [{ type: 'order_paid' }, { type: 'replied' }]"),
  };

  tool(
    "create_email_sequence",
    "Create an automation (email sequence) in one go: name, trigger, and steps (emails from a template, custom HTML or plain text, with waits between them). It's saved as a draft; turn it on with set_workflow_status after the user agrees.",
    { ...subArg, name: z.string().min(1).max(120), ...sequenceArgs },
    async ({ sub_account_id, name, trigger, steps, exit_on }) => {
      const a = await editor(sub_account_id);
      const sub = a.scope.subAccountId;
      const stored = await toSteps(ctx, sub, steps ?? []);
      const id = await ctx.as(async (tx) => {
        const wid = await createWorkflow(tx, a.scope, name);
        await saveWorkflow(tx, sub, wid, { name, trigger: (trigger ?? { type: "form_submitted", formId: null }) as never, steps: stored, exitOn: (exit_on ?? []) as never });
        return wid;
      });
      return { id, status: "draft", steps: stored.length, url: `${ctx.origin}/s/${sub}/automations/${id}`, next: "Review it, then turn it on with set_workflow_status (ask the user first)." };
    },
  );

  tool(
    "update_email_sequence",
    "Change an automation's name, trigger, steps (replaces all of them) or exit goals. Works for any workflow; read it first with get_workflow. Changes to an active workflow apply to contacts as they reach each step.",
    { ...subArg, workflow_id: z.uuid(), name: z.string().min(1).max(120).optional(), ...sequenceArgs },
    async ({ sub_account_id, workflow_id, name, trigger, steps, exit_on }) => {
      const a = await editor(sub_account_id);
      const sub = a.scope.subAccountId;
      const wf = await ctx.as((tx) => getWorkflow(tx, sub, workflow_id));
      if (!wf) throw new UserFacingError("No workflow with that id.");
      const stored = steps ? await toSteps(ctx, sub, steps) : wf.steps;
      await ctx.as((tx) => saveWorkflow(tx, sub, workflow_id, { name: name ?? wf.name, trigger: (trigger ?? wf.trigger) as never, steps: stored, exitOn: (exit_on ?? wf.exitOn) as never }));
      return { ok: true, id: workflow_id, status: wf.status, steps: stored.length, url: `${ctx.origin}/s/${sub}/automations/${workflow_id}` };
    },
  );
}
