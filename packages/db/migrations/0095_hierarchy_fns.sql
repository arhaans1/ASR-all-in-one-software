-- Hierarchy phase 1: the permission catalog, system roles, memberships (backfilled and kept in step
-- with agency_members / sub_account_members), and app.can() / app.in_scope(). Existing policies
-- are unchanged in this phase; see docs/HIERARCHY.md.

-- ── catalog seed (generated from @asr/core permissions-catalog: scripts/permissions-seed.ts) ──
INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only) VALUES
  ('dashboard.view', 'dashboard', 'sub_account', 'See the dashboard', false, false),
  ('contacts.view', 'contacts', 'sub_account', 'Open contacts', false, false),
  ('contacts.create', 'contacts', 'sub_account', 'Add contacts', false, false),
  ('contacts.edit', 'contacts', 'sub_account', 'Edit contacts', false, false),
  ('contacts.delete', 'contacts', 'sub_account', 'Delete contacts', true, false),
  ('contacts.import', 'contacts', 'sub_account', 'Import contacts', false, false),
  ('contacts.export', 'contacts', 'sub_account', 'Export contacts', true, false),
  ('opportunities.view', 'opportunities', 'sub_account', 'Open opportunities', false, false),
  ('opportunities.create', 'opportunities', 'sub_account', 'Add deals', false, false),
  ('opportunities.edit', 'opportunities', 'sub_account', 'Edit and move deals', false, false),
  ('opportunities.delete', 'opportunities', 'sub_account', 'Delete deals', true, false),
  ('conversations.view', 'conversations', 'sub_account', 'Open conversations', false, false),
  ('conversations.send', 'conversations', 'sub_account', 'Send messages', false, false),
  ('conversations.assign', 'conversations', 'sub_account', 'Assign conversations', false, false),
  ('conversations.broadcast', 'conversations', 'sub_account', 'Send broadcasts', false, false),
  ('conversations.whatsapp_qr', 'conversations', 'sub_account', 'Use unofficial WhatsApp (QR)', true, true),
  ('calendars.view', 'calendars', 'sub_account', 'Open calendars', false, false),
  ('calendars.book', 'calendars', 'sub_account', 'Book and move appointments', false, false),
  ('calendars.manage', 'calendars', 'sub_account', 'Create and change calendars', false, false),
  ('funnels.view', 'funnels', 'sub_account', 'Open pages, funnels and forms', false, false),
  ('funnels.edit', 'funnels', 'sub_account', 'Edit pages, funnels and forms', false, false),
  ('funnels.publish', 'funnels', 'sub_account', 'Publish pages and funnels', false, false),
  ('funnels.delete', 'funnels', 'sub_account', 'Delete pages, funnels and forms', true, false),
  ('funnels.custom_code', 'funnels', 'sub_account', 'Custom JS/CSS on pages', true, true),
  ('funnels.domains', 'funnels', 'sub_account', 'Connect custom domains', true, true),
  ('automations.view', 'automations', 'sub_account', 'Open automations', false, false),
  ('automations.edit', 'automations', 'sub_account', 'Edit automations', false, false),
  ('automations.publish', 'automations', 'sub_account', 'Turn automations on and off', false, false),
  ('payments.view', 'payments', 'sub_account', 'Open payments', false, false),
  ('payments.manage', 'payments', 'sub_account', 'Products and payment settings', false, false),
  ('payments.refund', 'payments', 'sub_account', 'Refund payments', true, false),
  ('webinars.view', 'webinars', 'sub_account', 'Open webinars', false, false),
  ('webinars.edit', 'webinars', 'sub_account', 'Edit webinars', false, false),
  ('webinars.publish', 'webinars', 'sub_account', 'Publish webinars and go live', false, false),
  ('reporting.view', 'reporting', 'sub_account', 'Open reports', false, false),
  ('reporting.export', 'reporting', 'sub_account', 'Export reports', true, false),
  ('courses.view', 'courses', 'sub_account', 'Open courses', false, false),
  ('courses.edit', 'courses', 'sub_account', 'Edit courses and give access', false, false),
  ('community.view', 'community', 'sub_account', 'Open the community', false, false),
  ('community.moderate', 'community', 'sub_account', 'Moderate the community', false, false),
  ('meta_ads.view', 'meta_ads', 'sub_account', 'Open Meta Ads', false, false),
  ('meta_ads.manage', 'meta_ads', 'sub_account', 'Connect and change Meta Ads', true, false),
  ('onboarding.view', 'onboarding', 'sub_account', 'Open client onboarding', false, false),
  ('onboarding.manage', 'onboarding', 'sub_account', 'Manage client onboarding', false, false),
  ('projects.view', 'projects', 'sub_account', 'Open projects', false, false),
  ('projects.edit', 'projects', 'sub_account', 'Edit projects', false, false),
  ('media.view', 'media', 'sub_account', 'Open media', false, false),
  ('media.upload', 'media', 'sub_account', 'Upload media', false, false),
  ('media.delete', 'media', 'sub_account', 'Delete media', true, false),
  ('settings.view', 'settings', 'sub_account', 'Open settings', false, false),
  ('settings.edit', 'settings', 'sub_account', 'Change settings, custom fields and values', false, false),
  ('settings.integrations', 'settings', 'sub_account', 'Connect integrations and keys', true, false),
  ('settings.billing', 'settings', 'sub_account', 'Billing', true, false),
  ('users.view', 'users', 'sub_account', 'See the team', false, false),
  ('users.manage_users', 'users', 'sub_account', 'Invite and change team members', true, false),
  ('users.impersonate', 'users', 'sub_account', 'Log in as a team member', true, true),
  ('project_studio.view', 'project_studio', 'sub_account', 'Open Project Studio', false, false),
  ('project_studio.generate', 'project_studio', 'sub_account', 'Generate with AI', true, true),
  ('project_studio.edit', 'project_studio', 'sub_account', 'Edit drafts', false, false),
  ('project_studio.edit_copy', 'project_studio', 'sub_account', 'Edit copy in review', true, true),
  ('project_studio.send_for_review', 'project_studio', 'sub_account', 'Send for review', false, false),
  ('project_studio.comment', 'project_studio', 'sub_account', 'Comment', false, false),
  ('project_studio.approve', 'project_studio', 'sub_account', 'Approve or request changes', false, false),
  ('sub_accounts.view', 'sub_accounts', 'agency', 'See client accounts', false, false),
  ('sub_accounts.create', 'sub_accounts', 'agency', 'Create client accounts', false, false),
  ('sub_accounts.delete', 'sub_accounts', 'agency', 'Delete client accounts', true, false),
  ('sub_accounts.transfer', 'sub_accounts', 'agency', 'Move a client account to another agency', true, true),
  ('team.manage', 'team', 'agency', 'Invite and change agency staff', true, false),
  ('snapshots.manage', 'snapshots', 'agency', 'Snapshots', false, false),
  ('saas_plans.manage', 'saas_plans', 'agency', 'Client plans', false, false),
  ('white_label.manage', 'white_label', 'agency', 'White-label branding and domains', true, false),
  ('billing.manage', 'billing', 'agency', 'Agency billing', true, false),
  ('ai_settings.manage', 'ai_settings', 'agency', 'AI settings and keys', true, false),
  ('api.write_tokens', 'api', 'agency', 'MCP and API write tokens', true, true),
  ('tenant.export', 'tenant', 'agency', 'Export all agency data', true, true),
  ('tenant.hard_delete', 'tenant', 'agency', 'Permanently delete agency data', true, true),
  ('platform.agencies', 'platform', 'platform', 'Manage agencies', true, false),
  ('platform.plans', 'platform', 'platform', 'Manage plans and entitlements', true, false),
  ('platform.superadmin_keys', 'platform', 'platform', 'Switch on super-admin-only permissions for an agency', true, false),
  ('platform.support', 'platform', 'platform', 'Support access (only with an agency''s grant)', true, false)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, level = excluded.level, label = excluded.label, is_sensitive = excluded.is_sensitive, superadmin_only = excluded.superadmin_only;
--> statement-breakpoint
DELETE FROM public.permissions WHERE key NOT IN ('dashboard.view', 'contacts.view', 'contacts.create', 'contacts.edit', 'contacts.delete', 'contacts.import', 'contacts.export', 'opportunities.view', 'opportunities.create', 'opportunities.edit', 'opportunities.delete', 'conversations.view', 'conversations.send', 'conversations.assign', 'conversations.broadcast', 'conversations.whatsapp_qr', 'calendars.view', 'calendars.book', 'calendars.manage', 'funnels.view', 'funnels.edit', 'funnels.publish', 'funnels.delete', 'funnels.custom_code', 'funnels.domains', 'automations.view', 'automations.edit', 'automations.publish', 'payments.view', 'payments.manage', 'payments.refund', 'webinars.view', 'webinars.edit', 'webinars.publish', 'reporting.view', 'reporting.export', 'courses.view', 'courses.edit', 'community.view', 'community.moderate', 'meta_ads.view', 'meta_ads.manage', 'onboarding.view', 'onboarding.manage', 'projects.view', 'projects.edit', 'media.view', 'media.upload', 'media.delete', 'settings.view', 'settings.edit', 'settings.integrations', 'settings.billing', 'users.view', 'users.manage_users', 'users.impersonate', 'project_studio.view', 'project_studio.generate', 'project_studio.edit', 'project_studio.edit_copy', 'project_studio.send_for_review', 'project_studio.comment', 'project_studio.approve', 'sub_accounts.view', 'sub_accounts.create', 'sub_accounts.delete', 'sub_accounts.transfer', 'team.manage', 'snapshots.manage', 'saas_plans.manage', 'white_label.manage', 'billing.manage', 'ai_settings.manage', 'api.write_tokens', 'tenant.export', 'tenant.hard_delete', 'platform.agencies', 'platform.plans', 'platform.superadmin_keys', 'platform.support');
--> statement-breakpoint
INSERT INTO public.roles (key, level, name, is_system, rank) VALUES
  ('platform_owner', 'platform', 'Platform owner', true, 1000),
  ('platform_admin', 'platform', 'Platform admin', true, 900),
  ('platform_support', 'platform', 'Platform support', true, 800),
  ('agency_owner', 'agency', 'Agency owner', true, 700),
  ('agency_admin', 'agency', 'Agency admin', true, 600),
  ('agency_manager', 'agency', 'Agency manager', true, 500),
  ('agency_staff', 'agency', 'Agency staff', true, 400),
  ('sub_owner', 'sub_account', 'Account owner', true, 300),
  ('sub_admin', 'sub_account', 'Account admin', true, 200),
  ('sub_member', 'sub_account', 'Team member', true, 100),
  ('client_reviewer', 'sub_account', 'Client reviewer', true, 50)
ON CONFLICT (key) DO UPDATE SET level = excluded.level, name = excluded.name, rank = excluded.rank;
--> statement-breakpoint
DELETE FROM public.role_permissions rp USING public.roles r WHERE rp.role_id = r.id AND r.is_system;
--> statement-breakpoint
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, g.permission_key FROM (VALUES
  ('platform_owner', 'platform.agencies'),
  ('platform_owner', 'platform.plans'),
  ('platform_owner', 'platform.superadmin_keys'),
  ('platform_owner', 'platform.support'),
  ('platform_admin', 'platform.agencies'),
  ('platform_admin', 'platform.plans'),
  ('platform_support', 'platform.support'),
  ('agency_owner', 'sub_accounts.view'),
  ('agency_owner', 'sub_accounts.create'),
  ('agency_owner', 'sub_accounts.delete'),
  ('agency_owner', 'sub_accounts.transfer'),
  ('agency_owner', 'team.manage'),
  ('agency_owner', 'snapshots.manage'),
  ('agency_owner', 'saas_plans.manage'),
  ('agency_owner', 'white_label.manage'),
  ('agency_owner', 'billing.manage'),
  ('agency_owner', 'ai_settings.manage'),
  ('agency_owner', 'api.write_tokens'),
  ('agency_owner', 'tenant.export'),
  ('agency_owner', 'tenant.hard_delete'),
  ('agency_owner', 'dashboard.view'),
  ('agency_owner', 'contacts.view'),
  ('agency_owner', 'contacts.create'),
  ('agency_owner', 'contacts.edit'),
  ('agency_owner', 'contacts.delete'),
  ('agency_owner', 'contacts.import'),
  ('agency_owner', 'contacts.export'),
  ('agency_owner', 'opportunities.view'),
  ('agency_owner', 'opportunities.create'),
  ('agency_owner', 'opportunities.edit'),
  ('agency_owner', 'opportunities.delete'),
  ('agency_owner', 'conversations.view'),
  ('agency_owner', 'conversations.send'),
  ('agency_owner', 'conversations.assign'),
  ('agency_owner', 'conversations.broadcast'),
  ('agency_owner', 'conversations.whatsapp_qr'),
  ('agency_owner', 'calendars.view'),
  ('agency_owner', 'calendars.book'),
  ('agency_owner', 'calendars.manage'),
  ('agency_owner', 'funnels.view'),
  ('agency_owner', 'funnels.edit'),
  ('agency_owner', 'funnels.publish'),
  ('agency_owner', 'funnels.delete'),
  ('agency_owner', 'funnels.custom_code'),
  ('agency_owner', 'funnels.domains'),
  ('agency_owner', 'automations.view'),
  ('agency_owner', 'automations.edit'),
  ('agency_owner', 'automations.publish'),
  ('agency_owner', 'payments.view'),
  ('agency_owner', 'payments.manage'),
  ('agency_owner', 'payments.refund'),
  ('agency_owner', 'webinars.view'),
  ('agency_owner', 'webinars.edit'),
  ('agency_owner', 'webinars.publish'),
  ('agency_owner', 'reporting.view'),
  ('agency_owner', 'reporting.export'),
  ('agency_owner', 'courses.view'),
  ('agency_owner', 'courses.edit'),
  ('agency_owner', 'community.view'),
  ('agency_owner', 'community.moderate'),
  ('agency_owner', 'meta_ads.view'),
  ('agency_owner', 'meta_ads.manage'),
  ('agency_owner', 'onboarding.view'),
  ('agency_owner', 'onboarding.manage'),
  ('agency_owner', 'projects.view'),
  ('agency_owner', 'projects.edit'),
  ('agency_owner', 'media.view'),
  ('agency_owner', 'media.upload'),
  ('agency_owner', 'media.delete'),
  ('agency_owner', 'settings.view'),
  ('agency_owner', 'settings.edit'),
  ('agency_owner', 'settings.integrations'),
  ('agency_owner', 'settings.billing'),
  ('agency_owner', 'users.view'),
  ('agency_owner', 'users.manage_users'),
  ('agency_owner', 'users.impersonate'),
  ('agency_owner', 'project_studio.view'),
  ('agency_owner', 'project_studio.generate'),
  ('agency_owner', 'project_studio.edit'),
  ('agency_owner', 'project_studio.edit_copy'),
  ('agency_owner', 'project_studio.send_for_review'),
  ('agency_owner', 'project_studio.comment'),
  ('agency_owner', 'project_studio.approve'),
  ('agency_admin', 'sub_accounts.view'),
  ('agency_admin', 'sub_accounts.create'),
  ('agency_admin', 'sub_accounts.delete'),
  ('agency_admin', 'team.manage'),
  ('agency_admin', 'snapshots.manage'),
  ('agency_admin', 'saas_plans.manage'),
  ('agency_admin', 'ai_settings.manage'),
  ('agency_admin', 'api.write_tokens'),
  ('agency_admin', 'dashboard.view'),
  ('agency_admin', 'contacts.view'),
  ('agency_admin', 'contacts.create'),
  ('agency_admin', 'contacts.edit'),
  ('agency_admin', 'contacts.delete'),
  ('agency_admin', 'contacts.import'),
  ('agency_admin', 'contacts.export'),
  ('agency_admin', 'opportunities.view'),
  ('agency_admin', 'opportunities.create'),
  ('agency_admin', 'opportunities.edit'),
  ('agency_admin', 'opportunities.delete'),
  ('agency_admin', 'conversations.view'),
  ('agency_admin', 'conversations.send'),
  ('agency_admin', 'conversations.assign'),
  ('agency_admin', 'conversations.broadcast'),
  ('agency_admin', 'conversations.whatsapp_qr'),
  ('agency_admin', 'calendars.view'),
  ('agency_admin', 'calendars.book'),
  ('agency_admin', 'calendars.manage'),
  ('agency_admin', 'funnels.view'),
  ('agency_admin', 'funnels.edit'),
  ('agency_admin', 'funnels.publish'),
  ('agency_admin', 'funnels.delete'),
  ('agency_admin', 'funnels.custom_code'),
  ('agency_admin', 'funnels.domains'),
  ('agency_admin', 'automations.view'),
  ('agency_admin', 'automations.edit'),
  ('agency_admin', 'automations.publish'),
  ('agency_admin', 'payments.view'),
  ('agency_admin', 'payments.manage'),
  ('agency_admin', 'payments.refund'),
  ('agency_admin', 'webinars.view'),
  ('agency_admin', 'webinars.edit'),
  ('agency_admin', 'webinars.publish'),
  ('agency_admin', 'reporting.view'),
  ('agency_admin', 'reporting.export'),
  ('agency_admin', 'courses.view'),
  ('agency_admin', 'courses.edit'),
  ('agency_admin', 'community.view'),
  ('agency_admin', 'community.moderate'),
  ('agency_admin', 'meta_ads.view'),
  ('agency_admin', 'meta_ads.manage'),
  ('agency_admin', 'onboarding.view'),
  ('agency_admin', 'onboarding.manage'),
  ('agency_admin', 'projects.view'),
  ('agency_admin', 'projects.edit'),
  ('agency_admin', 'media.view'),
  ('agency_admin', 'media.upload'),
  ('agency_admin', 'media.delete'),
  ('agency_admin', 'settings.view'),
  ('agency_admin', 'settings.edit'),
  ('agency_admin', 'settings.integrations'),
  ('agency_admin', 'users.view'),
  ('agency_admin', 'users.manage_users'),
  ('agency_admin', 'users.impersonate'),
  ('agency_admin', 'project_studio.view'),
  ('agency_admin', 'project_studio.generate'),
  ('agency_admin', 'project_studio.edit'),
  ('agency_admin', 'project_studio.edit_copy'),
  ('agency_admin', 'project_studio.send_for_review'),
  ('agency_admin', 'project_studio.comment'),
  ('agency_admin', 'project_studio.approve'),
  ('agency_manager', 'sub_accounts.view'),
  ('agency_manager', 'dashboard.view'),
  ('agency_manager', 'contacts.view'),
  ('agency_manager', 'contacts.create'),
  ('agency_manager', 'contacts.edit'),
  ('agency_manager', 'contacts.delete'),
  ('agency_manager', 'contacts.import'),
  ('agency_manager', 'contacts.export'),
  ('agency_manager', 'opportunities.view'),
  ('agency_manager', 'opportunities.create'),
  ('agency_manager', 'opportunities.edit'),
  ('agency_manager', 'opportunities.delete'),
  ('agency_manager', 'conversations.view'),
  ('agency_manager', 'conversations.send'),
  ('agency_manager', 'conversations.assign'),
  ('agency_manager', 'conversations.broadcast'),
  ('agency_manager', 'conversations.whatsapp_qr'),
  ('agency_manager', 'calendars.view'),
  ('agency_manager', 'calendars.book'),
  ('agency_manager', 'calendars.manage'),
  ('agency_manager', 'funnels.view'),
  ('agency_manager', 'funnels.edit'),
  ('agency_manager', 'funnels.publish'),
  ('agency_manager', 'funnels.delete'),
  ('agency_manager', 'funnels.custom_code'),
  ('agency_manager', 'funnels.domains'),
  ('agency_manager', 'automations.view'),
  ('agency_manager', 'automations.edit'),
  ('agency_manager', 'automations.publish'),
  ('agency_manager', 'payments.view'),
  ('agency_manager', 'payments.manage'),
  ('agency_manager', 'payments.refund'),
  ('agency_manager', 'webinars.view'),
  ('agency_manager', 'webinars.edit'),
  ('agency_manager', 'webinars.publish'),
  ('agency_manager', 'reporting.view'),
  ('agency_manager', 'reporting.export'),
  ('agency_manager', 'courses.view'),
  ('agency_manager', 'courses.edit'),
  ('agency_manager', 'community.view'),
  ('agency_manager', 'community.moderate'),
  ('agency_manager', 'meta_ads.view'),
  ('agency_manager', 'meta_ads.manage'),
  ('agency_manager', 'onboarding.view'),
  ('agency_manager', 'onboarding.manage'),
  ('agency_manager', 'projects.view'),
  ('agency_manager', 'projects.edit'),
  ('agency_manager', 'media.view'),
  ('agency_manager', 'media.upload'),
  ('agency_manager', 'media.delete'),
  ('agency_manager', 'settings.view'),
  ('agency_manager', 'settings.edit'),
  ('agency_manager', 'settings.integrations'),
  ('agency_manager', 'users.view'),
  ('agency_manager', 'users.manage_users'),
  ('agency_manager', 'project_studio.view'),
  ('agency_manager', 'project_studio.generate'),
  ('agency_manager', 'project_studio.edit'),
  ('agency_manager', 'project_studio.edit_copy'),
  ('agency_manager', 'project_studio.send_for_review'),
  ('agency_manager', 'project_studio.comment'),
  ('agency_manager', 'project_studio.approve'),
  ('agency_staff', 'sub_accounts.view'),
  ('agency_staff', 'dashboard.view'),
  ('agency_staff', 'contacts.view'),
  ('agency_staff', 'contacts.create'),
  ('agency_staff', 'contacts.edit'),
  ('agency_staff', 'contacts.import'),
  ('agency_staff', 'opportunities.view'),
  ('agency_staff', 'opportunities.create'),
  ('agency_staff', 'opportunities.edit'),
  ('agency_staff', 'conversations.view'),
  ('agency_staff', 'conversations.send'),
  ('agency_staff', 'conversations.assign'),
  ('agency_staff', 'conversations.broadcast'),
  ('agency_staff', 'calendars.view'),
  ('agency_staff', 'calendars.book'),
  ('agency_staff', 'calendars.manage'),
  ('agency_staff', 'funnels.view'),
  ('agency_staff', 'funnels.edit'),
  ('agency_staff', 'funnels.publish'),
  ('agency_staff', 'automations.view'),
  ('agency_staff', 'automations.edit'),
  ('agency_staff', 'automations.publish'),
  ('agency_staff', 'payments.view'),
  ('agency_staff', 'payments.manage'),
  ('agency_staff', 'webinars.view'),
  ('agency_staff', 'webinars.edit'),
  ('agency_staff', 'webinars.publish'),
  ('agency_staff', 'reporting.view'),
  ('agency_staff', 'courses.view'),
  ('agency_staff', 'courses.edit'),
  ('agency_staff', 'community.view'),
  ('agency_staff', 'community.moderate'),
  ('agency_staff', 'meta_ads.view'),
  ('agency_staff', 'onboarding.view'),
  ('agency_staff', 'onboarding.manage'),
  ('agency_staff', 'projects.view'),
  ('agency_staff', 'projects.edit'),
  ('agency_staff', 'media.view'),
  ('agency_staff', 'media.upload'),
  ('agency_staff', 'project_studio.view'),
  ('agency_staff', 'project_studio.edit'),
  ('agency_staff', 'project_studio.send_for_review'),
  ('agency_staff', 'project_studio.comment'),
  ('agency_staff', 'project_studio.approve'),
  ('sub_owner', 'dashboard.view'),
  ('sub_owner', 'contacts.view'),
  ('sub_owner', 'contacts.create'),
  ('sub_owner', 'contacts.edit'),
  ('sub_owner', 'contacts.delete'),
  ('sub_owner', 'contacts.import'),
  ('sub_owner', 'contacts.export'),
  ('sub_owner', 'opportunities.view'),
  ('sub_owner', 'opportunities.create'),
  ('sub_owner', 'opportunities.edit'),
  ('sub_owner', 'opportunities.delete'),
  ('sub_owner', 'conversations.view'),
  ('sub_owner', 'conversations.send'),
  ('sub_owner', 'conversations.assign'),
  ('sub_owner', 'conversations.broadcast'),
  ('sub_owner', 'calendars.view'),
  ('sub_owner', 'calendars.book'),
  ('sub_owner', 'calendars.manage'),
  ('sub_owner', 'funnels.view'),
  ('sub_owner', 'funnels.edit'),
  ('sub_owner', 'funnels.publish'),
  ('sub_owner', 'funnels.delete'),
  ('sub_owner', 'automations.view'),
  ('sub_owner', 'automations.edit'),
  ('sub_owner', 'automations.publish'),
  ('sub_owner', 'payments.view'),
  ('sub_owner', 'payments.manage'),
  ('sub_owner', 'payments.refund'),
  ('sub_owner', 'webinars.view'),
  ('sub_owner', 'webinars.edit'),
  ('sub_owner', 'webinars.publish'),
  ('sub_owner', 'reporting.view'),
  ('sub_owner', 'reporting.export'),
  ('sub_owner', 'courses.view'),
  ('sub_owner', 'courses.edit'),
  ('sub_owner', 'community.view'),
  ('sub_owner', 'community.moderate'),
  ('sub_owner', 'meta_ads.view'),
  ('sub_owner', 'meta_ads.manage'),
  ('sub_owner', 'onboarding.view'),
  ('sub_owner', 'onboarding.manage'),
  ('sub_owner', 'projects.view'),
  ('sub_owner', 'projects.edit'),
  ('sub_owner', 'media.view'),
  ('sub_owner', 'media.upload'),
  ('sub_owner', 'media.delete'),
  ('sub_owner', 'settings.view'),
  ('sub_owner', 'settings.edit'),
  ('sub_owner', 'settings.integrations'),
  ('sub_owner', 'settings.billing'),
  ('sub_owner', 'users.view'),
  ('sub_owner', 'users.manage_users'),
  ('sub_owner', 'project_studio.view'),
  ('sub_owner', 'project_studio.edit'),
  ('sub_owner', 'project_studio.send_for_review'),
  ('sub_owner', 'project_studio.comment'),
  ('sub_owner', 'project_studio.approve'),
  ('sub_admin', 'dashboard.view'),
  ('sub_admin', 'contacts.view'),
  ('sub_admin', 'contacts.create'),
  ('sub_admin', 'contacts.edit'),
  ('sub_admin', 'contacts.delete'),
  ('sub_admin', 'contacts.import'),
  ('sub_admin', 'contacts.export'),
  ('sub_admin', 'opportunities.view'),
  ('sub_admin', 'opportunities.create'),
  ('sub_admin', 'opportunities.edit'),
  ('sub_admin', 'opportunities.delete'),
  ('sub_admin', 'conversations.view'),
  ('sub_admin', 'conversations.send'),
  ('sub_admin', 'conversations.assign'),
  ('sub_admin', 'conversations.broadcast'),
  ('sub_admin', 'calendars.view'),
  ('sub_admin', 'calendars.book'),
  ('sub_admin', 'calendars.manage'),
  ('sub_admin', 'funnels.view'),
  ('sub_admin', 'funnels.edit'),
  ('sub_admin', 'funnels.publish'),
  ('sub_admin', 'funnels.delete'),
  ('sub_admin', 'automations.view'),
  ('sub_admin', 'automations.edit'),
  ('sub_admin', 'automations.publish'),
  ('sub_admin', 'payments.view'),
  ('sub_admin', 'payments.manage'),
  ('sub_admin', 'payments.refund'),
  ('sub_admin', 'webinars.view'),
  ('sub_admin', 'webinars.edit'),
  ('sub_admin', 'webinars.publish'),
  ('sub_admin', 'reporting.view'),
  ('sub_admin', 'reporting.export'),
  ('sub_admin', 'courses.view'),
  ('sub_admin', 'courses.edit'),
  ('sub_admin', 'community.view'),
  ('sub_admin', 'community.moderate'),
  ('sub_admin', 'meta_ads.view'),
  ('sub_admin', 'meta_ads.manage'),
  ('sub_admin', 'onboarding.view'),
  ('sub_admin', 'onboarding.manage'),
  ('sub_admin', 'projects.view'),
  ('sub_admin', 'projects.edit'),
  ('sub_admin', 'media.view'),
  ('sub_admin', 'media.upload'),
  ('sub_admin', 'media.delete'),
  ('sub_admin', 'settings.view'),
  ('sub_admin', 'settings.edit'),
  ('sub_admin', 'settings.integrations'),
  ('sub_admin', 'users.view'),
  ('sub_admin', 'users.manage_users'),
  ('sub_admin', 'project_studio.view'),
  ('sub_admin', 'project_studio.edit'),
  ('sub_admin', 'project_studio.send_for_review'),
  ('sub_admin', 'project_studio.comment'),
  ('sub_admin', 'project_studio.approve'),
  ('sub_member', 'dashboard.view'),
  ('client_reviewer', 'dashboard.view'),
  ('client_reviewer', 'reporting.view'),
  ('client_reviewer', 'project_studio.view'),
  ('client_reviewer', 'project_studio.comment'),
  ('client_reviewer', 'project_studio.approve')
) AS g(role_key, permission_key) JOIN public.roles r ON r.key = g.role_key;
--> statement-breakpoint
-- ── end catalog seed ──

-- ── Triggers ─────────────────────────────────────────────────────────────────────────
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.roles FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.memberships FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.roles FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.memberships FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.membership_overrides FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.agency_superadmin_keys FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- ── RLS: the catalog is readable; memberships by the person and their managers. Writes go
-- through the sync triggers below (and, from phase 2, permission settings). ─────────────
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.membership_overrides ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.agency_superadmin_keys ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.permissions, public.roles, public.role_permissions, public.memberships, public.membership_overrides, public.agency_superadmin_keys FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY permissions_select ON public.permissions FOR SELECT TO authenticated USING (true);
--> statement-breakpoint
CREATE POLICY roles_select ON public.roles FOR SELECT TO authenticated USING (agency_id IS NULL OR app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY role_permissions_select ON public.role_permissions FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.roles r WHERE r.id = role_id AND (r.agency_id IS NULL OR app.is_agency_member(r.agency_id))));
--> statement-breakpoint
CREATE POLICY memberships_select ON public.memberships FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR (CASE WHEN sub_account_id IS NULL THEN app.is_agency_member(agency_id) ELSE app.can_manage_sub_account(sub_account_id) END));
--> statement-breakpoint
CREATE POLICY membership_overrides_select ON public.membership_overrides FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.memberships m WHERE m.id = membership_id));
--> statement-breakpoint
CREATE POLICY agency_superadmin_keys_select ON public.agency_superadmin_keys FOR SELECT TO authenticated USING (app.is_agency_member(agency_id));
--> statement-breakpoint

-- ── Keeping memberships in step with the existing team tables ───────────────────────────
CREATE FUNCTION app.system_role_id(p_key text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.id FROM public.roles r WHERE r.key = p_key AND r.is_system;
$$;
--> statement-breakpoint

-- Agency owner → Agency owner; agency staff (who today manage every client account) → Agency admin.
-- A custom role given in permission settings is kept when the legacy row changes.
CREATE FUNCTION app.sync_agency_member() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_role uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public.memberships WHERE user_id = OLD.user_id AND agency_id = OLD.agency_id AND sub_account_id IS NULL;
    RETURN NULL;
  END IF;
  v_role := app.system_role_id(CASE WHEN NEW.role = 'owner' THEN 'agency_owner' ELSE 'agency_admin' END);
  INSERT INTO public.memberships (user_id, agency_id, sub_account_id, role_id, data_scope)
  VALUES (NEW.user_id, NEW.agency_id, NULL, v_role, 'all')
  ON CONFLICT ON CONSTRAINT memberships_user_place_key DO UPDATE SET role_id = excluded.role_id
    WHERE public.memberships.role_id IN (app.system_role_id('agency_owner'), app.system_role_id('agency_admin'));
  RETURN NULL;
END; $$;
--> statement-breakpoint

-- Sub-account admin → Account admin; user → Team member with their modules as allow overrides
-- (every non-sensitive key of each module, which is what module access means today).
CREATE FUNCTION app.sync_sub_account_member() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_role uuid; v_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public.memberships WHERE user_id = OLD.user_id AND agency_id = OLD.agency_id AND sub_account_id = OLD.sub_account_id;
    RETURN NULL;
  END IF;
  v_role := app.system_role_id(CASE WHEN NEW.role = 'admin' THEN 'sub_admin' ELSE 'sub_member' END);
  INSERT INTO public.memberships (user_id, agency_id, sub_account_id, role_id, data_scope)
  VALUES (NEW.user_id, NEW.agency_id, NEW.sub_account_id, v_role, 'all')
  ON CONFLICT ON CONSTRAINT memberships_user_place_key DO UPDATE SET role_id = excluded.role_id
    WHERE public.memberships.role_id IN (app.system_role_id('sub_admin'), app.system_role_id('sub_member'))
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN NULL; END IF; -- kept a custom role: leave its overrides alone
  DELETE FROM public.membership_overrides o WHERE o.membership_id = v_id AND o.effect = 'allow';
  IF NEW.role = 'user' THEN
    INSERT INTO public.membership_overrides (membership_id, permission_key, effect)
    SELECT v_id, p.key, 'allow' FROM public.permissions p
    WHERE p.level = 'sub_account' AND p.module = ANY (NEW.modules) AND NOT p.is_sensitive
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.system_role_id(text), app.sync_agency_member(), app.sync_sub_account_member() FROM public;
--> statement-breakpoint
CREATE TRIGGER sync_membership AFTER INSERT OR UPDATE OR DELETE ON public.agency_members FOR EACH ROW EXECUTE FUNCTION app.sync_agency_member();
--> statement-breakpoint
CREATE TRIGGER sync_membership AFTER INSERT OR UPDATE OR DELETE ON public.sub_account_members FOR EACH ROW EXECUTE FUNCTION app.sync_sub_account_member();
--> statement-breakpoint

-- Backfill: run the same mapping for everyone already on a team (the triggers fire on a no-op update).
UPDATE public.agency_members SET role = role;
--> statement-breakpoint
UPDATE public.sub_account_members SET role = role;
--> statement-breakpoint

-- ── app.can() and friends ──────────────────────────────────────────────────────────────
-- Whether one membership grants a key: its role has it or an override allows it, and no override denies it.
CREATE FUNCTION app.membership_grants(p_membership_id uuid, p_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (EXISTS (SELECT 1 FROM public.memberships m JOIN public.role_permissions rp ON rp.role_id = m.role_id WHERE m.id = p_membership_id AND rp.permission_key = p_key)
          OR EXISTS (SELECT 1 FROM public.membership_overrides o WHERE o.membership_id = p_membership_id AND o.permission_key = p_key AND o.effect = 'allow'))
     AND NOT EXISTS (SELECT 1 FROM public.membership_overrides o WHERE o.membership_id = p_membership_id AND o.permission_key = p_key AND o.effect = 'deny');
$$;
--> statement-breakpoint

-- May the signed-in user do this in this sub-account? The ceiling, in order: the key exists; a
-- super-admin-only key is switched on for the agency; one of their active memberships covering the
-- sub-account (agency-wide or this one) grants it; and, for anything but "<module>.view", they can
-- open the module. Plan and feature states join the ceiling in phase 3; support grants in phase 5.
-- Platform staff get nothing here without a membership (no blanket bypass).
CREATE FUNCTION app.can(p_sub_account_id uuid, p_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH perm AS (SELECT p.key, p.module, p.level, p.superadmin_only FROM public.permissions p WHERE p.key = p_key AND p.level IN ('sub_account', 'agency')),
  sa AS (SELECT s.agency_id FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.status = 'active'),
  ms AS (SELECT m.id FROM public.memberships m JOIN sa ON sa.agency_id = m.agency_id
         WHERE m.user_id = auth.uid() AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = p_sub_account_id))
  SELECT EXISTS (
    SELECT 1 FROM perm, sa
    WHERE (NOT perm.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = sa.agency_id AND k.permission_key = perm.key))
      AND EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.key))
      AND (perm.level = 'agency' OR perm.key = perm.module || '.view' OR EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.module || '.view'))));
$$;
--> statement-breakpoint

-- Agency-level keys (client accounts, staff, snapshots, plans, billing…): agency-wide memberships only.
CREATE FUNCTION app.can_agency(p_agency_id uuid, p_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.permissions p
    JOIN public.memberships m ON m.agency_id = p_agency_id AND m.user_id = auth.uid() AND m.status = 'active' AND m.sub_account_id IS NULL
    WHERE p.key = p_key AND p.level = 'agency'
      AND (NOT p.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = p_agency_id AND k.permission_key = p.key))
      AND app.membership_grants(m.id, p.key));
$$;
--> statement-breakpoint

-- The widest data scope among the user's memberships covering the sub-account (null: none).
CREATE FUNCTION app.data_scope(p_sub_account_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN bool_or(m.data_scope = 'all') THEN 'all' WHEN bool_or(m.data_scope = 'team') THEN 'team' WHEN bool_or(m.data_scope = 'assigned') THEN 'assigned' END
  FROM public.memberships m JOIN public.sub_accounts s ON s.id = p_sub_account_id AND s.agency_id = m.agency_id
  WHERE m.user_id = auth.uid() AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = p_sub_account_id);
$$;
--> statement-breakpoint

-- Whether a record is within the user's data scope: "all", or assigned to / owned by them. "team"
-- (teams come in phase 2) is treated as "assigned" until then, so it fails closed.
CREATE FUNCTION app.in_scope(p_sub_account_id uuid, p_module text, p_owner_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN d.scope IS NULL THEN false WHEN d.scope = 'all' THEN true ELSE p_owner_user_id IS NOT NULL AND p_owner_user_id = auth.uid() END
  FROM (SELECT app.data_scope(p_sub_account_id) AS scope) d;
$$;
--> statement-breakpoint

-- Everything the signed-in user may do in a sub-account (for menus and buttons).
CREATE FUNCTION app.my_permissions(p_sub_account_id uuid) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.key FROM public.permissions p WHERE p.level IN ('sub_account', 'agency') AND app.can(p_sub_account_id, p.key) ORDER BY p.key;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.membership_grants(uuid, text), app.can(uuid, text), app.can_agency(uuid, text), app.data_scope(uuid), app.in_scope(uuid, text, uuid), app.my_permissions(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.can(uuid, text), app.can_agency(uuid, text), app.data_scope(uuid), app.in_scope(uuid, text, uuid), app.my_permissions(uuid) TO authenticated;
