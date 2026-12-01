import { z } from "zod";

/** Browser-safe workflow definitions: triggers and steps. */

export const TRIGGER_TYPES = {
  form_submitted: "Form submitted",
  appointment_booked: "Appointment booked",
  order_paid: "Payment received",
  contact_created: "Contact created",
  tag_added: "Tag added",
  webinar_registered: "Registered for a webinar",
  webinar_attended: "Attended a webinar",
  webinar_missed: "Missed a webinar (no-show)",
  webinar_offer_clicked: "Clicked a webinar offer",
} as const;
export type TriggerType = keyof typeof TRIGGER_TYPES;

export const triggerSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("form_submitted"), formId: z.string().nullable() }),
  z.object({ type: z.literal("appointment_booked"), calendarId: z.string().nullable() }),
  z.object({ type: z.literal("order_paid"), productId: z.string().nullable() }),
  z.object({ type: z.literal("contact_created") }),
  z.object({ type: z.literal("tag_added"), tag: z.string().trim().min(1, "Choose the tag").max(50) }),
  z.object({ type: z.literal("webinar_registered"), webinarId: z.string().nullable() }),
  z.object({ type: z.literal("webinar_attended"), webinarId: z.string().nullable() }),
  z.object({ type: z.literal("webinar_missed"), webinarId: z.string().nullable() }),
  z.object({ type: z.literal("webinar_offer_clicked"), webinarId: z.string().nullable() }),
]);

/** Triggers that can be narrowed to one webinar. */
export const WEBINAR_TRIGGERS = ["webinar_registered", "webinar_attended", "webinar_missed", "webinar_offer_clicked"] as const;
export const isWebinarTrigger = (t: string): t is (typeof WEBINAR_TRIGGERS)[number] => (WEBINAR_TRIGGERS as readonly string[]).includes(t);
export type WorkflowTrigger = z.infer<typeof triggerSchema>;

export const EXIT_GOALS = {
  appointment_booked: "They book an appointment",
  order_paid: "They pay",
  replied: "They reply (WhatsApp)",
  tag_added: "They get a tag",
} as const;
export const exitGoalSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("appointment_booked") }),
  z.object({ type: z.literal("order_paid") }),
  z.object({ type: z.literal("replied") }),
  z.object({ type: z.literal("tag_added"), tag: z.string().trim().min(1, "Choose the tag").max(50) }),
]);
export type ExitGoal = z.infer<typeof exitGoalSchema>;

export const STOP_CONDITIONS = {
  booked: "they've booked an appointment",
  paid: "they've paid",
  replied: "they've replied",
  has_tag: "they have the tag",
  missing_tag: "they don't have the tag",
} as const;

export const STEP_TYPES = {
  wait: "Wait",
  send_email: "Send email",
  send_whatsapp: "Send WhatsApp message",
  send_whatsapp_template: "Send WhatsApp template",
  add_tag: "Add tag",
  remove_tag: "Remove tag",
  create_opportunity: "Create deal",
  grant_course: "Give course access",
  grant_community: "Give community access",
  stop_if: "Stop if…",
} as const;
export type StepType = keyof typeof STEP_TYPES;

const id = z.string().min(1).max(40);
export const stepSchema = z.discriminatedUnion("type", [
  z.object({ id, type: z.literal("wait"), amount: z.coerce.number().int().min(1).max(365), unit: z.enum(["minutes", "hours", "days"]) }),
  z.object({ id, type: z.literal("send_email"), subject: z.string().trim().min(1, "Add a subject").max(200), body: z.string().trim().min(1, "Write the email").max(10_000) }),
  /**
   * channel "qr": free text through the linked WhatsApp (QR), any time. channel "api": the official
   * Cloud API, either an approved template (any time) or free text (only within 24 hours of the
   * contact's last message). Steps saved before the choice existed are "api" free text.
   */
  z
    .object({
      id,
      type: z.literal("send_whatsapp"),
      channel: z.enum(["qr", "api"]).default("api"),
      body: z.string().trim().max(4096).default(""),
      template: z.string().trim().max(512).default(""),
      language: z.string().trim().max(10).default("en"),
      params: z.array(z.string().max(500)).max(10).default([]),
      /** The template's header variable, and its link-button variables (by button position). */
      header: z.string().max(500).default(""),
      urlButtons: z.array(z.object({ index: z.number().int().min(0).max(9), param: z.string().max(500) })).max(2).default([]),
    })
    .superRefine((s, ctx) => {
      if (s.channel === "api" && s.template) {
        if (!/^[a-z0-9_]{1,512}$/.test(s.template)) ctx.addIssue({ code: "custom", path: ["template"], message: "Template names are lowercase with underscores, as approved in Meta" });
        if (!/^[a-z]{2}(_[A-Z]{2})?$/.test(s.language)) ctx.addIssue({ code: "custom", path: ["language"], message: "Language code like en or en_US" });
      } else if (!s.body) ctx.addIssue({ code: "custom", path: ["body"], message: "Write the message" });
    }),
  z.object({
    id,
    type: z.literal("send_whatsapp_template"),
    template: z.string().trim().regex(/^[a-z0-9_]{1,512}$/, "Template names are lowercase with underscores, as approved in Meta"),
    language: z.string().trim().regex(/^[a-z]{2}(_[A-Z]{2})?$/, "Language code like en or en_US"),
    params: z.array(z.string().max(500)).max(10),
  }),
  z.object({ id, type: z.literal("add_tag"), tag: z.string().trim().min(1, "Choose a tag").max(50) }),
  z.object({ id, type: z.literal("remove_tag"), tag: z.string().trim().min(1, "Choose a tag").max(50) }),
  z.object({
    id,
    type: z.literal("create_opportunity"),
    pipelineId: z.string().min(1, "Choose a pipeline"),
    stageId: z.string().min(1, "Choose a stage"),
    title: z.string().trim().min(1, "Name the deal").max(200),
    value: z.coerce.number().min(0).max(1e12),
  }),
  z.object({ id, type: z.literal("grant_course"), courseId: z.string().min(1, "Choose a course") }),
  z.object({ id, type: z.literal("grant_community"), communityId: z.string().min(1, "Choose a community") }),
  z.object({ id, type: z.literal("stop_if"), condition: z.enum(["booked", "paid", "replied", "has_tag", "missing_tag"]), tag: z.string().trim().max(50) }),
]);
export type WorkflowStep = z.infer<typeof stepSchema>;

export function newStep(type: StepType, stepId: string): WorkflowStep {
  switch (type) {
    case "wait":
      return { id: stepId, type, amount: 1, unit: "days" };
    case "send_email":
      return { id: stepId, type, subject: "Thanks, {{contact.first_name | there}}!", body: "Hi {{contact.first_name | there}},\n\n" };
    case "send_whatsapp":
      return { id: stepId, type, channel: "qr", body: "Hi {{contact.first_name | there}}! ", template: "", language: "en", params: [], header: "", urlButtons: [] };
    case "send_whatsapp_template":
      return { id: stepId, type, template: "", language: "en", params: ["{{contact.first_name}}"] };
    case "add_tag":
    case "remove_tag":
      return { id: stepId, type, tag: "" };
    case "create_opportunity":
      return { id: stepId, type, pipelineId: "", stageId: "", title: "{{contact.name}}", value: 0 };
    case "grant_course":
      return { id: stepId, type, courseId: "" };
    case "grant_community":
      return { id: stepId, type, communityId: "" };
    case "stop_if":
      return { id: stepId, type, condition: "booked", tag: "" };
  }
}

export function waitMs(step: Extract<WorkflowStep, { type: "wait" }>) {
  return step.amount * { minutes: 60_000, hours: 3_600_000, days: 86_400_000 }[step.unit];
}

export function describeStep(s: WorkflowStep): string {
  switch (s.type) {
    case "wait":
      return `Wait ${s.amount} ${s.amount === 1 ? s.unit.replace(/s$/, "") : s.unit}`;
    case "send_email":
      return `Email: ${s.subject}`;
    case "send_whatsapp":
      if (s.channel === "qr") return `WhatsApp (QR): ${s.body.slice(0, 60)}`;
      return s.template ? `WhatsApp template: ${s.template}` : `WhatsApp: ${s.body.slice(0, 60)}`;
    case "send_whatsapp_template":
      return `WhatsApp template: ${s.template || "(choose)"}`;
    case "add_tag":
      return `Add tag “${s.tag}”`;
    case "remove_tag":
      return `Remove tag “${s.tag}”`;
    case "create_opportunity":
      return `Create deal “${s.title}”`;
    case "grant_course":
      return "Give course access";
    case "grant_community":
      return "Give community access";
    case "stop_if":
      return `Stop if ${STOP_CONDITIONS[s.condition]}${s.condition.endsWith("tag") ? ` “${s.tag}”` : ""}`;
  }
}
