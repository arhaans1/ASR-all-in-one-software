-- "Delete automations" (automations.delete; docs/HIERARCHY.md, docs/AUTOMATIONS-MCP.md "Deleting automations"):
-- deleting a workflow (the Automations list's row menu and bulk Delete, the editor, MCP delete_workflow and
-- delete_workflows, a lead scoring rule, a funnel's automations) now also needs this key, on top of what writes
-- workflows today (app.can_manage_sub_account). Sensitive, like the other modules' Delete keys. Additive: everyone who
-- can delete workflows today keeps it (their role, their agency's version of it or their own override gives them
-- "Edit settings"); agencies take it away on Roles.

-- 1. The key (permissions-catalog.ts).
INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only) VALUES
  ('automations.delete', 'automations', 'sub_account', 'Delete automations', true, false)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, level = excluded.level, label = excluded.label, is_sensitive = excluded.is_sensitive, superadmin_only = excluded.superadmin_only;
--> statement-breakpoint

-- 2. Built-in roles that hold the sensitive client-account keys: Agency owner, admin and manager, Account owner and admin.
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, 'automations.delete' FROM public.roles r
WHERE r.is_system AND r.key IN ('agency_owner', 'agency_admin', 'agency_manager', 'sub_owner', 'sub_admin')
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 3. Agencies' own versions of built-in roles: the key is known (not "New") where the built-in role has it, and on
-- wherever the version can edit settings (so it can delete workflows today).
UPDATE public.agency_role_edits e
SET base_permissions = CASE WHEN r.key IN ('agency_owner', 'agency_admin', 'agency_manager', 'sub_owner', 'sub_admin')
                            THEN (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(e.base_permissions || ARRAY['automations.delete']::text[]) x)
                            ELSE e.base_permissions END,
    permissions = CASE WHEN 'settings.edit' = ANY (e.permissions)
                       THEN (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(e.permissions || ARRAY['automations.delete']::text[]) x)
                       ELSE e.permissions END
FROM public.roles r
WHERE r.id = e.role_id AND r.is_system
  AND (r.key IN ('agency_owner', 'agency_admin', 'agency_manager', 'sub_owner', 'sub_admin') OR 'settings.edit' = ANY (e.permissions));
--> statement-breakpoint

-- 4. Agencies' custom roles that edit settings.
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT rp.role_id, 'automations.delete' FROM public.role_permissions rp JOIN public.roles r ON r.id = rp.role_id
WHERE NOT r.is_system AND rp.permission_key = 'settings.edit'
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 5. People given "Edit settings" one by one.
INSERT INTO public.membership_overrides (membership_id, permission_key, effect)
SELECT o.membership_id, 'automations.delete', 'allow' FROM public.membership_overrides o
WHERE o.permission_key = 'settings.edit' AND o.effect = 'allow'
ON CONFLICT (membership_id, permission_key) DO NOTHING;
--> statement-breakpoint

-- 6. Deletes by people need the key (platform support with the agency's support grant, as for every workflow write).
-- The server's own deletes (purges of deleted accounts, cascades) don't go through this policy.
CREATE POLICY workflows_delete_key ON public.workflows AS RESTRICTIVE FOR DELETE TO authenticated
  USING (app.platform_sub_access(sub_account_id) OR app.can(sub_account_id, 'automations.delete'));
