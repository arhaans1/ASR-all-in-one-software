-- "Custom code on pages (head/body scripts)" (funnels.custom_code) is open by default (docs/FUNNELS.md "What the custom
-- code permission covers"): no longer a super-admin-only key an agency needs switched on, and every agency and client
-- role has it. It stays a permission of its own: a role or a person can have it turned off, and app.guard_custom_code
-- still refuses head / body code without it. Additive: nobody loses anything; old agency_superadmin_keys rows are left.

-- 1. Not super-admin-only any more (permissions-catalog.ts).
UPDATE public.permissions SET superadmin_only = false WHERE key = 'funnels.custom_code';
--> statement-breakpoint

-- 2. Built-in roles. Team members still need the Pages module (app.can asks for funnels.view too).
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, 'funnels.custom_code' FROM public.roles r
WHERE r.is_system AND r.key IN ('agency_owner', 'agency_admin', 'agency_manager', 'agency_staff', 'sub_owner', 'sub_admin', 'sub_member')
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 3. Agencies' custom roles (and client accounts' own) that edit pages.
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT rp.role_id, 'funnels.custom_code' FROM public.role_permissions rp JOIN public.roles r ON r.id = rp.role_id
WHERE NOT r.is_system AND rp.permission_key = 'funnels.edit'
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 4. Agencies' own versions of built-in roles (they replace the built-in role's keys): on where the version edits pages,
-- and in every Team member version, as in the built-in one. A version that already knew the key and left it out keeps it
-- off. The key is then known (not "New") where the built-in role has it.
UPDATE public.agency_role_edits e
SET permissions = CASE WHEN NOT 'funnels.custom_code' = ANY (e.base_permissions) AND (r.key = 'sub_member' OR 'funnels.edit' = ANY (e.permissions))
                       THEN (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(e.permissions || ARRAY['funnels.custom_code']::text[]) x)
                       ELSE e.permissions END,
    base_permissions = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(e.base_permissions || ARRAY['funnels.custom_code']::text[]) x)
FROM public.roles r
WHERE r.id = e.role_id AND r.is_system
  AND r.key IN ('agency_owner', 'agency_admin', 'agency_manager', 'agency_staff', 'sub_owner', 'sub_admin', 'sub_member');
