-- Projects board (docs/PROJECTS.md "Agency projects"): two more statuses, matching the old internal project tool.
-- "pending_approval" is a column on the board (work delivered, waiting for the client to sign off) and "archived"
-- takes finished projects off every list but the Archived tab. Only widens the check; existing rows are unchanged.
ALTER TABLE public.projects DROP CONSTRAINT "projects_status_check";
--> statement-breakpoint
ALTER TABLE public.projects ADD CONSTRAINT "projects_status_check"
  CHECK (status IN ('onboarding', 'in_progress', 'pending_approval', 'on_hold', 'launched', 'closed', 'archived'));
