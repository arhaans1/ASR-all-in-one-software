/**
 * Browser-safe WhatsApp template basics without zod (the browser bundles that show templates stay small); the
 * template rules (zod) are in whatsapp-template-schema.ts, which re-exports these.
 */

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
