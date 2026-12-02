import type { FunnelKind } from "../funnel-settings";
import { freeWebinar } from "./free-webinar";
import type { FunnelTemplate } from "./types";

export type { ChecklistItem, FunnelTemplate, TemplateContext, TemplateIds, WhatsAppTemplateSpec } from "./types";

/** Templates by funnel type. Types not listed yet show as "coming next" in the picker. */
export const TEMPLATES: Partial<Record<FunnelKind, FunnelTemplate>> = {
  free_webinar: freeWebinar,
};
