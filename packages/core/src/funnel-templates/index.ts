import type { FunnelKind } from "../funnel-settings";
import { longFormCall, vslCall } from "./call-booking";
import { blank } from "./blank";
import { cam } from "./cam";
import { freeWebinar } from "./free-webinar";
import { leadGen } from "./lead-gen";
import { leadMagnet } from "./lead-magnet";
import { paidLongFormCall } from "./paid-long-form";
import { paidVslCall } from "./paid-vsl";
import { paidWebinar } from "./paid-webinar";
import type { FunnelTemplate } from "./types";

export type { ChecklistItem, FunnelTemplate, TemplateContext, TemplateIds, WhatsAppTemplateSpec } from "./types";

/** Templates by funnel type. `ready: false` ones are scaffolds: their unfinished parts are "to do" checklist items. */
export const TEMPLATES: Partial<Record<FunnelKind, FunnelTemplate>> = {
  free_webinar: freeWebinar,
  paid_webinar: paidWebinar,
  long_form_call: longFormCall,
  paid_long_form_call: paidLongFormCall,
  vsl_call: vslCall,
  cam,
  lead_magnet: leadMagnet,
  paid_vsl_call: paidVslCall,
  lead_gen: leadGen,
  blank,
};
