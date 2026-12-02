-- Switch on "Generate with AI" (project_studio.generate, super-admin-only) for ASR's own agency,
-- so the platform owner doesn't have to toggle it in Agency → Roles. Inserts only; a no-op where
-- the ASR agency doesn't exist (e.g. test databases).
INSERT INTO public.agency_superadmin_keys (agency_id, permission_key)
SELECT a.id, 'project_studio.generate' FROM public.agencies a
WHERE a.id = '87a6b1df-f7d2-48f9-b1f1-1f9bc38d6a05' OR a.slug = 'asr-demo'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
-- The system agency owner role carries the key (it already does; kept here so this holds everywhere).
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, 'project_studio.generate' FROM public.roles r WHERE r.key = 'agency_owner' AND r.agency_id IS NULL
ON CONFLICT DO NOTHING;
