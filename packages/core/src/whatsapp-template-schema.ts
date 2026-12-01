/**
 * Browser-safe: WhatsApp (Cloud API) message templates. The rules follow Meta's: lowercase names,
 * body variables {{1}}, {{2}}… in order with a sample for each, short header and footer, up to 10 buttons.
 */
import { z } from "zod";

export const TEMPLATE_CATEGORIES = {
  UTILITY: "Utility (updates about something they asked for)",
  MARKETING: "Marketing (offers, news, reminders to buy)",
  AUTHENTICATION: "Authentication (one-time codes)",
} as const;
export type TemplateCategory = keyof typeof TEMPLATE_CATEGORIES;

export const TEMPLATE_STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  pending: "In review",
  approved: "Approved",
  rejected: "Rejected",
  paused: "Paused",
  disabled: "Disabled",
};

/** The variable numbers used in a text, e.g. "Hi {{1}}, see {{2}}" → [1, 2]. */
export function templateVariables(text: string | null | undefined): number[] {
  const nums = [...(text ?? "").matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]));
  return [...new Set(nums)].sort((a, b) => a - b);
}

/** Puts values into {{1}}, {{2}}…; missing ones stay visible as {{n}}. */
export function fillTemplate(text: string, values: string[]): string {
  return text.replace(/\{\{\s*(\d+)\s*\}\}/g, (all, n: string) => values[Number(n) - 1]?.trim() || all);
}

/** Variables must be numbered 1, 2, 3… in the order they first appear. */
const variablesInOrder = (text: string) => {
  const seen = [...new Set([...text.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1])))];
  return seen.every((n, i) => n === i + 1);
};

export const templateButton = z.discriminatedUnion("type", [
  z.object({ type: z.literal("QUICK_REPLY"), text: z.string().trim().min(1, "Button text").max(25, "Button text: 25 characters at most") }),
  z.object({
    type: z.literal("URL"),
    text: z.string().trim().min(1, "Button text").max(25, "Button text: 25 characters at most"),
    url: z
      .string()
      .trim()
      .max(2000)
      .refine((v) => /^https:\/\/[^\s{}]+(\{\{1\}\})?$/.test(v), "Use a full https:// link; a {{1}} variable may only go at the end"),
    example: z.string().trim().max(2000).optional(),
  }),
  z.object({
    type: z.literal("PHONE_NUMBER"),
    text: z.string().trim().min(1, "Button text").max(25, "Button text: 25 characters at most"),
    phone: z.string().trim().regex(/^\+\d{8,15}$/, "Phone number with country code, e.g. +919876543210"),
  }),
]);
export type TemplateButtonInput = z.infer<typeof templateButton>;

export const templateInput = z
  .object({
    name: z
      .string()
      .trim()
      .regex(/^[a-z0-9_]{1,512}$/, "Name: lowercase letters, numbers and underscores only, e.g. enquiry_thank_you"),
    language: z
      .string()
      .trim()
      .regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, "Language code like en, en_US or hi"),
    category: z.enum(["UTILITY", "MARKETING", "AUTHENTICATION"]),
    headerText: z.string().trim().max(60, "Header: 60 characters at most").default(""),
    headerExample: z.string().trim().max(200).default(""),
    body: z.string().trim().min(1, "Write the message").max(1024, "Message: 1,024 characters at most"),
    bodyExamples: z.array(z.string().trim().max(500)).max(20).default([]),
    footer: z.string().trim().max(60, "Footer: 60 characters at most").default(""),
    buttons: z.array(templateButton).max(10, "Up to 10 buttons").default([]),
  })
  .superRefine((t, ctx) => {
    const body = templateVariables(t.body);
    if (!variablesInOrder(t.body)) ctx.addIssue({ code: "custom", path: ["body"], message: "Number the variables in order: {{1}}, {{2}}, {{3}}…" });
    else if (body.length && (t.bodyExamples.length < body.length || t.bodyExamples.slice(0, body.length).some((x) => !x)))
      ctx.addIssue({ code: "custom", path: ["bodyExamples"], message: "Give a sample value for every variable (Meta needs them to review the template)" });
    if (/^\s*\{\{\d+\}\}|\{\{\d+\}\}\s*$/.test(t.body)) ctx.addIssue({ code: "custom", path: ["body"], message: "The message can't start or end with a variable" });
    const head = templateVariables(t.headerText);
    if (head.length > 1 || (head.length === 1 && head[0] !== 1)) ctx.addIssue({ code: "custom", path: ["headerText"], message: "The header can have one variable: {{1}}" });
    else if (head.length === 1 && !t.headerExample) ctx.addIssue({ code: "custom", path: ["headerExample"], message: "Give a sample value for the header variable" });
    if (templateVariables(t.footer).length) ctx.addIssue({ code: "custom", path: ["footer"], message: "The footer can't have variables" });
    for (const [i, b] of t.buttons.entries()) {
      if (b.type === "URL" && b.url.endsWith("{{1}}") && !b.example) ctx.addIssue({ code: "custom", path: ["buttons", i, "example"], message: "Give a sample link for the button's variable" });
    }
    if (t.buttons.filter((b) => b.type === "URL").length > 2) ctx.addIssue({ code: "custom", path: ["buttons"], message: "Up to 2 link buttons" });
    if (t.buttons.filter((b) => b.type === "PHONE_NUMBER").length > 1) ctx.addIssue({ code: "custom", path: ["buttons"], message: "Only 1 call button" });
  });
export type TemplateInput = z.infer<typeof templateInput>;

/** Meta's "components" for a template. */
export function templateComponents(t: TemplateInput) {
  const components: Record<string, unknown>[] = [];
  if (t.headerText) {
    components.push({ type: "HEADER", format: "TEXT", text: t.headerText, ...(templateVariables(t.headerText).length ? { example: { header_text: [t.headerExample] } } : {}) });
  }
  const vars = templateVariables(t.body);
  components.push({ type: "BODY", text: t.body, ...(vars.length ? { example: { body_text: [t.bodyExamples.slice(0, vars.length)] } } : {}) });
  if (t.footer) components.push({ type: "FOOTER", text: t.footer });
  if (t.buttons.length) {
    components.push({
      type: "BUTTONS",
      buttons: t.buttons.map((b) =>
        b.type === "QUICK_REPLY"
          ? { type: "QUICK_REPLY", text: b.text }
          : b.type === "URL"
            ? { type: "URL", text: b.text, url: b.url, ...(b.url.endsWith("{{1}}") ? { example: [b.example] } : {}) }
            : { type: "PHONE_NUMBER", text: b.text, phone_number: b.phone },
      ),
    });
  }
  return components;
}

/** Meta's status words → ours. */
export function templateStatusFromMeta(s: string | null | undefined): "pending" | "approved" | "rejected" | "paused" | "disabled" | null {
  switch ((s ?? "").toUpperCase()) {
    case "APPROVED":
    case "REINSTATED":
      return "approved";
    case "PENDING":
    case "IN_APPEAL":
      return "pending";
    case "REJECTED":
      return "rejected";
    case "PAUSED":
    case "FLAGGED":
    case "LIMIT_EXCEEDED":
      return "paused";
    case "DISABLED":
    case "DELETED":
    case "PENDING_DELETION":
    case "ARCHIVED":
      return "disabled";
    default:
      return null;
  }
}
