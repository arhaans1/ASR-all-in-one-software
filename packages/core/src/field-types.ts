/** Custom field types. Safe to import in the browser (no server code). */
export const CUSTOM_FIELD_TYPES = [
  { type: "text", label: "Single line text", group: "Text" },
  { type: "textarea", label: "Multi-line text", group: "Text" },
  { type: "list", label: "Text-box list", group: "Text" },
  { type: "email", label: "Email", group: "Text" },
  { type: "phone", label: "Phone", group: "Text" },
  { type: "url", label: "Link (URL)", group: "Text" },
  { type: "number", label: "Number", group: "Numbers" },
  { type: "monetary", label: "Money (₹)", group: "Numbers" },
  { type: "select", label: "Dropdown (one choice)", group: "Choices" },
  { type: "multi_select", label: "Checkboxes (many choices)", group: "Choices" },
  { type: "radio", label: "Radio buttons", group: "Choices" },
  { type: "checkbox", label: "Yes / no", group: "Choices" },
  { type: "date", label: "Date", group: "Date" },
  { type: "time", label: "Time", group: "Date" },
  { type: "datetime", label: "Date and time", group: "Date" },
] as const;

export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number]["type"];
export const CUSTOM_FIELD_TYPE_KEYS = CUSTOM_FIELD_TYPES.map((t) => t.type) as [CustomFieldType, ...CustomFieldType[]];

/** Types whose values come from a list of choices. */
export const OPTION_FIELD_TYPES: readonly CustomFieldType[] = ["select", "multi_select", "radio"];

export const CUSTOM_FIELD_OBJECTS = [
  { object: "contact", label: "Contacts" },
  { object: "opportunity", label: "Deals" },
] as const;
export type CustomFieldObject = (typeof CUSTOM_FIELD_OBJECTS)[number]["object"];

export function fieldTypeLabel(type: string): string {
  return CUSTOM_FIELD_TYPES.find((t) => t.type === type)?.label ?? type;
}
