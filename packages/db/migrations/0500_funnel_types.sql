-- Onboarding revamp (docs/ONBOARDING-REVAMP.md): seven funnel types, stored on the client account (picked when it's
-- created) and on projects. Old project values move to the new names: VSL → vsl_call, Webinar → free_webinar,
-- CAM → cam. New project status ready_to_launch.
ALTER TABLE "projects" DROP CONSTRAINT "projects_funnel_type_check";--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_status_check";--> statement-breakpoint
UPDATE "projects" SET "funnel_type" = CASE "funnel_type" WHEN 'VSL' THEN 'vsl_call' WHEN 'Webinar' THEN 'free_webinar' WHEN 'CAM' THEN 'cam' END
  WHERE "funnel_type" IN ('VSL', 'Webinar', 'CAM');--> statement-breakpoint
ALTER TABLE "sub_accounts" ADD COLUMN "funnel_type" text;--> statement-breakpoint
ALTER TABLE "sub_accounts" ADD CONSTRAINT "sub_accounts_funnel_type_check" CHECK ("sub_accounts"."funnel_type" in ('free_webinar', 'paid_webinar', 'vsl_call', 'paid_vsl_call', 'long_form_call', 'cam', 'lead_magnet'));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_funnel_type_check" CHECK ("projects"."funnel_type" in ('free_webinar', 'paid_webinar', 'vsl_call', 'paid_vsl_call', 'long_form_call', 'cam', 'lead_magnet'));--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_status_check" CHECK ("projects"."status" in ('onboarding', 'in_progress', 'pending_approval', 'ready_to_launch', 'on_hold', 'launched', 'closed', 'archived'));
