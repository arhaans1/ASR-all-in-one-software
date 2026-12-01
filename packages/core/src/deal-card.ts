/** Browser-safe: the fields a person can choose to show on deal cards (opportunities board). */
export const DEAL_CARD_FIELDS = [
  { key: "contact", label: "Contact" },
  { key: "value", label: "Value" },
  { key: "company", label: "Company" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "tags", label: "Contact tags" },
  { key: "source", label: "Source" },
  { key: "owner", label: "Owner" },
  { key: "created", label: "Created on" },
  { key: "updated", label: "Updated on" },
] as const;

export const DEFAULT_DEAL_CARD = ["contact", "value", "created", "updated"];

/** Keeps known fields (built-in, or "custom:<key>" deal fields) in the chosen order; falls back to the default. */
export function parseDealCard(raw: unknown, customKeys: string[] = []): string[] {
  if (!Array.isArray(raw)) return DEFAULT_DEAL_CARD;
  const known = new Set<string>([...DEAL_CARD_FIELDS.map((f) => f.key), ...customKeys.map((k) => `custom:${k}`)]);
  const out = [...new Set(raw.filter((k): k is string => typeof k === "string" && known.has(k)))];
  return out.slice(0, 20);
}
