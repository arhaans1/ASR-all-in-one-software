import "server-only";
import {
  addBuiltinFunnelType,
  archiveAgencyFunnelType,
  cleanTemplateTask,
  createAgencyFunnelType,
  FUNNEL_KIND_KEYS,
  funnelTypeTaskCount,
  getAgencyAccess,
  getAgencyFunnelType,
  getAgencyIntakeForm,
  getAgencyOnboardingSteps,
  isBuiltinIntakeSection,
  isLockedIntakeField,
  listAgencyFunnelTypes,
  missingBuiltinFunnelTypes,
  reorderAgencyFunnelTypes,
  saveIntakeForm,
  saveOnboardingSteps,
  updateAgencyFunnelType,
  UserFacingError,
  type AgencyFunnelType,
  type OnboardingStep,
  type StoredIntakeSection,
} from "@asr/core";
import { z } from "zod";
import type { McpCtx, ToolFn } from "./context";

/** Funnel types with their task templates, onboarding steps and the onboarding form, per agency (Client delivery, docs/ONBOARDING-REVAMP.md §9). Agency scope only. */
export function funnelTypeTools(tool: ToolFn, ctx: McpCtx) {
  if (ctx.fixedSubAccountId) return; // old single-account keys have no agency scope

  const member = async (agencyId: string) => {
    const access = await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId));
    if (!access) throw new UserFacingError("You aren't in that agency.");
  };
  const summary = (t: AgencyFunnelType) => ({ key: t.key, name: t.name, projectName: t.projectName, builderType: t.builderType, taskCount: funnelTypeTaskCount(t), archived: t.archived });
  const full = (t: AgencyFunnelType) => ({
    ...summary(t),
    phases: t.template.map((p) => ({ name: p.name, due_after: p.dueAfter ?? null, due_days: p.dueDays ?? null, tasks: p.tasks.map((x) => ({ name: x.name, owner: x.owner, is_approval: Boolean(x.isApproval), task_key: x.taskKey ?? null, start_days: x.startDays ?? null, duration_days: x.durationDays ?? null, depends_on: x.dependsOn ?? null })) })),
  });
  const settingsUrl = (agencyId: string) => `${ctx.origin}/agency/${agencyId}/client-delivery`;
  const builder = z.enum(FUNNEL_KIND_KEYS as [string, ...string[]]);

  tool(
    "list_agency_funnel_types",
    "An agency's funnel types: what its client accounts can pick (New client account, set_funnel_type, launch_project) and the project each launches. " +
      "customised false means the agency still uses the built-in list (the first change copies it). missingBuiltin lists built-in types an agency's own copy " +
      "doesn't have (add them with add_builtin_agency_funnel_type).",
    { agency_id: z.uuid(), include_archived: z.boolean().default(false) },
    async ({ agency_id, include_archived }) => {
      await member(agency_id);
      const { customised, types } = await ctx.as((tx) => listAgencyFunnelTypes(tx, agency_id, { includeArchived: true }));
      const missingBuiltin = customised ? missingBuiltinFunnelTypes(types).map((t) => ({ key: t.key, name: t.name, builderType: t.builderType })) : [];
      return { customised, types: types.filter((t) => include_archived || !t.archived).map(summary), missingBuiltin, settingsUrl: settingsUrl(agency_id) };
    },
    { readOnly: true },
  );

  tool(
    "get_agency_funnel_type",
    "One of an agency's funnel types with its task template: the phases and tasks a launched project gets after the shared Client Onboarding phase. " +
      "A phase is due due_days after onboarding is complete (due_after onboarding) or after the client's approval task (approval). " +
      "A task may start start_days business days after onboarding is complete and take duration_days (the project's timeline uses them), and wait for an earlier task (depends_on, by name): it can't be ticked until that one is done.",
    { agency_id: z.uuid(), key: z.string().min(2).max(64) },
    async ({ agency_id, key }) => {
      await member(agency_id);
      const t = await ctx.as((tx) => getAgencyFunnelType(tx, agency_id, key, { includeArchived: true }));
      if (!t) throw new UserFacingError("Funnel type not found.");
      return full(t);
    },
    { readOnly: true },
  );

  tool(
    "create_agency_funnel_type",
    "Add a funnel type to an agency (agency owners and admins). It gets an agency_<name> key. copy_from starts its template from another type's; " +
      "otherwise it's empty (set phases with update_agency_funnel_type). builder_type: the funnel builder's type for creating its funnel, if any.",
    { agency_id: z.uuid(), name: z.string().min(1).max(80), project_name: z.string().min(1).max(120).optional().describe("Defaults to \"<name> Funnel\""), builder_type: builder.optional(), copy_from: z.string().max(64).optional() },
    async ({ agency_id, name, project_name, builder_type, copy_from }) => {
      await member(agency_id);
      const t = await ctx.as((tx) => createAgencyFunnelType(tx, agency_id, { name, projectName: project_name, builderType: builder_type, copyFrom: copy_from }));
      return full(t);
    },
  );

  const phase = z.object({
    name: z.string().min(1).max(120),
    due_after: z.enum(["onboarding", "approval"]).nullable().optional(),
    due_days: z.number().int().min(0).max(365).nullable().optional(),
    tasks: z
      .array(
        z.object({
          name: z.string().min(1).max(300),
          owner: z.enum(["team", "client"]),
          is_approval: z.boolean().optional(),
          task_key: z.string().max(60).nullable().optional().describe("Keep the key a task already has (some features look tasks up by it)"),
          start_days: z.number().int().min(0).max(365).nullable().optional().describe("Business days after onboarding is complete when it starts (0 = the first day); places it on the timeline"),
          duration_days: z.number().int().min(1).max(365).nullable().optional().describe("Business days it takes"),
          depends_on: z.string().max(300).nullable().optional().describe("The name of an earlier task (one no other task shares) that must be done before this one can be ticked"),
        }),
      )
      .max(100),
  });

  tool(
    "update_agency_funnel_type",
    "Rename an agency's funnel type, change its project name or builder type, or replace its task template (phases, in order). Agency owners and admins. " +
      "Fields left out stay as they are. Projects already launched keep their tasks; set_funnel_type with project_id rebuilds one from the new template.",
    {
      agency_id: z.uuid(),
      key: z.string().min(2).max(64),
      name: z.string().min(1).max(80).optional(),
      project_name: z.string().min(1).max(120).optional(),
      builder_type: builder.nullable().optional(),
      phases: z.array(phase).max(30).optional(),
    },
    async ({ agency_id, key, name, project_name, builder_type, phases }) => {
      await member(agency_id);
      const template = phases?.map((p) => ({
        name: p.name,
        ...(p.due_after ? { dueAfter: p.due_after } : {}),
        ...(p.due_days !== null && p.due_days !== undefined ? { dueDays: p.due_days } : {}),
        tasks: p.tasks.map((x) => cleanTemplateTask({ name: x.name, owner: x.owner, isApproval: x.is_approval, taskKey: x.task_key ?? undefined, startDays: x.start_days, durationDays: x.duration_days, dependsOn: x.depends_on })),
      }));
      const t = await ctx.as((tx) => updateAgencyFunnelType(tx, agency_id, key, { name, projectName: project_name, builderType: builder_type, template }));
      return full(t);
    },
  );

  tool(
    "archive_agency_funnel_type",
    "Archive an agency's funnel type so new accounts can't pick it (accounts and projects already on it keep it), or bring it back with archived false. " +
      "Funnel types are never deleted. At least one stays live.",
    { agency_id: z.uuid(), key: z.string().min(2).max(64), archived: z.boolean().default(true) },
    async ({ agency_id, key, archived }) => {
      await member(agency_id);
      await ctx.as((tx) => archiveAgencyFunnelType(tx, agency_id, key, archived));
      return { key, archived };
    },
  );

  tool(
    "add_builtin_agency_funnel_type",
    "Add a built-in funnel type (a key from missingBuiltin in list_agency_funnel_types, e.g. lead_gen or blank) to an agency that customised its list, at the end with its " +
      "built-in task template. An archived copy is brought back instead. Agencies still on the built-in list already have every built-in type.",
    { agency_id: z.uuid(), key: z.string().min(2).max(64) },
    async ({ agency_id, key }) => {
      await member(agency_id);
      const type = await ctx.as((tx) => addBuiltinFunnelType(tx, agency_id, key));
      return { type: summary(type), settingsUrl: settingsUrl(agency_id) };
    },
  );

  tool(
    "reorder_agency_funnel_types",
    "Put an agency's funnel types in this order (as the pickers list them). Types not listed keep their place after these.",
    { agency_id: z.uuid(), keys: z.array(z.string().min(2).max(64)).min(1).max(50) },
    async ({ agency_id, keys }) => {
      await member(agency_id);
      await ctx.as((tx) => reorderAgencyFunnelTypes(tx, agency_id, keys));
      const { types } = await ctx.as((tx) => listAgencyFunnelTypes(tx, agency_id, { includeArchived: true }));
      return { types: types.map(summary) };
    },
  );

  // ── Onboarding steps (the checklist a managed client works through before the project starts) ──────────────────

  const stepOut = (x: OnboardingStep) => ({ key: x.key, kind: x.kind, name: x.name, required: x.required, url: x.url ?? null, help: x.help ?? null });

  tool(
    "get_onboarding_steps",
    "An agency's client onboarding checklist, in order. Kinds form, logo, photos, testimonials, meta, payment and domain are covered by the onboarding form, which ticks them; " +
      "link (opens url) and custom steps are ticked by the client. Onboarding is complete once every required step is done; optional ones don't count. " +
      "customised false means the agency still uses the built-in seven steps.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await member(agency_id);
      const { customised, steps } = await ctx.as((tx) => getAgencyOnboardingSteps(tx, agency_id));
      return { customised, steps: steps.map(stepOut), settingsUrl: settingsUrl(agency_id) };
    },
    { readOnly: true },
  );

  tool(
    "update_onboarding_steps",
    "Replace an agency's client onboarding checklist (the whole list, in order), or pass reset true to go back to the built-in steps. " +
      "Each built-in kind (form, logo, photos, testimonials, meta, payment, domain) can be listed once and gets its fixed key; link steps need an https url; " +
      "link and custom steps keep the key you pass back from get_onboarding_steps (or get a new step_ key). Up to 30 steps. " +
      "Projects launched from now on get these steps; the client's checklist follows straight away. Needs client_delivery.manage (agency owner or admin).",
    {
      agency_id: z.uuid(),
      reset: z.boolean().default(false),
      steps: z
        .array(
          z.object({
            key: z.string().max(60).optional(),
            kind: z.enum(["form", "logo", "photos", "testimonials", "meta", "payment", "domain", "link", "custom"]),
            name: z.string().min(1).max(120),
            required: z.boolean().default(true),
            url: z.string().max(1000).nullish(),
            help: z.string().max(500).nullish(),
          }),
        )
        .max(30)
        .optional(),
    },
    async ({ agency_id, reset, steps }) => {
      await member(agency_id);
      if (!reset && !steps) throw new UserFacingError("Pass steps, or reset true.");
      const saved = await ctx.as((tx) => saveOnboardingSteps(tx, agency_id, reset ? null : steps));
      return { customised: saved.customised, steps: saved.steps.map(stepOut) };
    },
  );

  const formOut = (sections: StoredIntakeSection[]) =>
    sections.map((s) => ({
      key: s.key,
      title: s.title,
      description: s.description ?? null,
      builtIn: isBuiltinIntakeSection(s.key),
      questions: s.fields.map((f) => ({
        key: f.key,
        label: f.label,
        kind: f.kind,
        required: f.counted,
        help: f.help ?? null,
        example: f.placeholder ?? null,
        builtIn: !f.key.startsWith("f_"),
        locked: isLockedIntakeField(s.key, f.key),
        ...(f.options ? { choices: f.options } : {}),
        ...(f.columns ? { columns: f.columns, maxRows: f.maxRows } : {}),
        ...(f.kind === "file" ? { accept: f.accept, maxFiles: f.maxFiles } : {}),
        ...(f.showIf ? { showIf: f.showIf } : {}),
      })),
    }));

  tool(
    "get_intake_form",
    "An agency's client onboarding form (the questions a managed client answers in the Onboarding tab), section by section. " +
      "Built-in sections and questions (builtIn true) keep what they do: logins are encrypted, the payment section connects Razorpay, the domain, payment and Meta sections and the form tick their onboarding steps. " +
      "locked questions stay while their section is in the form. The agency's own sections have sec_ keys and questions f_ keys. " +
      "The domain, payment and Meta sections only show to clients while their onboarding step is in get_onboarding_steps. customised false means the built-in form.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await member(agency_id);
      const { customised, sections } = await ctx.as((tx) => getAgencyIntakeForm(tx, agency_id));
      return { customised, sections: formOut(sections), settingsUrl: settingsUrl(agency_id) };
    },
    { readOnly: true },
  );

  tool(
    "update_intake_form",
    "Replace an agency's client onboarding form (all sections, in order, each with all its questions), or pass reset true to go back to the built-in form. " +
      "Start from get_intake_form and send it back changed. Built-in sections and questions are matched by key: you can rename them (title, label), change help, example and required, reorder or remove them " +
      "(locked questions are kept while their section is there). Your own questions take kind text, textarea, email, tel, url, select, multiselect (with choices: labels or {value, label}), checkbox, table (with columns and maxRows up to 50) or file (accept: images, media (images and videos), documents (PDF, Word, PowerPoint, Excel) or any; maxFiles 1 to 20; the client uploads them, they go to the Library). " +
      "Your own questions can also carry showIf {field: the key or label of a choice or tick-box question above it in the same section, equals: the choices (values or labels) that show it, or true / false for a tick box}. " +
      "pass back their key to keep answers already given (new ones get an f_ key, new sections a sec_ key). Up to 30 sections and 60 questions each. Clients see it straight away; answers already given stay saved. " +
      "Needs client_delivery.manage (agency owner or admin).",
    {
      agency_id: z.uuid(),
      reset: z.boolean().default(false),
      sections: z
        .array(
          z.object({
            key: z.string().max(60).optional(),
            title: z.string().min(1).max(120),
            description: z.string().max(500).nullish(),
            questions: z
              .array(
                z.object({
                  key: z.string().max(60).optional(),
                  label: z.string().min(1).max(300),
                  kind: z.string().max(30).optional(),
                  required: z.boolean().default(false),
                  help: z.string().max(500).nullish(),
                  example: z.string().max(500).nullish(),
                  choices: z.array(z.union([z.string(), z.object({ value: z.string().max(60).optional(), label: z.string() })])).max(50).nullish(),
                  columns: z.array(z.union([z.string(), z.object({ key: z.string().max(60).optional(), label: z.string() })])).max(10).nullish(),
                  maxRows: z.number().int().min(1).max(50).nullish(),
                  accept: z.enum(["images", "media", "documents", "any"]).nullish(),
                  maxFiles: z.number().int().min(1).max(20).nullish(),
                  showIf: z.object({ field: z.string().min(1).max(300), equals: z.array(z.union([z.string().max(200), z.boolean()])).min(1).max(50) }).nullish(),
                }),
              )
              .max(60)
              .default([]),
          }),
        )
        .max(30)
        .optional(),
    },
    async ({ agency_id, reset, sections }) => {
      await member(agency_id);
      if (!reset && !sections) throw new UserFacingError("Pass sections, or reset true.");
      const input = reset
        ? null
        : sections!.map((s) => ({
            key: s.key,
            title: s.title,
            description: s.description,
            fields: s.questions.map((q) => ({ key: q.key, label: q.label, kind: q.kind, counted: q.required, help: q.help, placeholder: q.example, options: q.choices, columns: q.columns, maxRows: q.maxRows, accept: q.accept, maxFiles: q.maxFiles, showIf: q.showIf })),
          }));
      const saved = await ctx.as((tx) => saveIntakeForm(tx, agency_id, input));
      return { customised: saved.customised, sections: formOut(saved.sections) };
    },
  );
}
