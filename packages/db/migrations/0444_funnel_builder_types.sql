-- Funnel builder types "lead_gen" (Lead generation) and "blank" (Start from scratch), docs/FUNNELS.md. paid_vsl_call is
-- listed too so this and the Paid VSL migration can apply in either order. Additive: existing funnels keep their type.
ALTER TABLE "funnels" DROP CONSTRAINT "funnels_type_check";--> statement-breakpoint
ALTER TABLE "funnels" ADD CONSTRAINT "funnels_type_check" CHECK ("funnels"."type" in ('free_webinar', 'paid_webinar', 'long_form_call', 'vsl_call', 'paid_vsl_call', 'cam', 'lead_magnet', 'lead_gen', 'blank'));