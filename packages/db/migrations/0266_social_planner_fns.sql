-- Social planner, stage 1 (docs/SOCIAL.md): Facebook Pages and Instagram professional accounts, posts, client approval,
-- and publishing by the worker. People work under RLS with the "social" module's keys; the worker claims and records
-- through app.social_publish_claim / app.social_target_result (app_service only).

-- ── Catalog: the module's permissions, the system roles that hold them, and the plan feature ─────────────────────
INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only) VALUES
  ('social.view', 'social', 'sub_account', 'Open the social planner', false, false),
  ('social.create', 'social', 'sub_account', 'Write and edit social posts', false, false),
  ('social.publish', 'social', 'sub_account', 'Schedule and publish social posts', false, false),
  ('social.approve', 'social', 'sub_account', 'Approve social posts', false, false),
  ('social.manage', 'social', 'sub_account', 'Connect Facebook and Instagram accounts', true, false)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, level = excluded.level, label = excluded.label, is_sensitive = excluded.is_sensitive, superadmin_only = excluded.superadmin_only;
--> statement-breakpoint
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, g.permission_key FROM (VALUES
  ('agency_owner', 'social.view'), ('agency_owner', 'social.create'), ('agency_owner', 'social.publish'), ('agency_owner', 'social.approve'), ('agency_owner', 'social.manage'),
  ('agency_admin', 'social.view'), ('agency_admin', 'social.create'), ('agency_admin', 'social.publish'), ('agency_admin', 'social.approve'), ('agency_admin', 'social.manage'),
  ('agency_manager', 'social.view'), ('agency_manager', 'social.create'), ('agency_manager', 'social.publish'), ('agency_manager', 'social.approve'), ('agency_manager', 'social.manage'),
  ('agency_staff', 'social.view'), ('agency_staff', 'social.create'), ('agency_staff', 'social.publish'), ('agency_staff', 'social.approve'),
  ('sub_owner', 'social.view'), ('sub_owner', 'social.create'), ('sub_owner', 'social.publish'), ('sub_owner', 'social.approve'), ('sub_owner', 'social.manage'),
  ('sub_admin', 'social.view'), ('sub_admin', 'social.create'), ('sub_admin', 'social.publish'), ('sub_admin', 'social.approve'), ('sub_admin', 'social.manage'),
  ('client_reviewer', 'social.view'), ('client_reviewer', 'social.approve')
) AS g(role_key, permission_key) JOIN public.roles r ON r.key = g.role_key AND r.is_system AND r.agency_id IS NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO public.features (key, label, gates, default_state) VALUES ('social', 'Social planner', 'social', 'enabled')
ON CONFLICT (key) DO UPDATE SET label = excluded.label, gates = excluded.gates, default_state = excluded.default_state;
--> statement-breakpoint

-- ── Media: the planner uses the library, which now also holds videos (MP4 / MOV, up to 50 MB) ─────────────────────
CREATE OR REPLACE FUNCTION app.media_can(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p_sub_account_id IS NOT NULL AND (
    app.has_module(p_sub_account_id, 'project_studio') OR app.has_module(p_sub_account_id, 'funnels')
    OR app.has_module(p_sub_account_id, 'conversations') OR app.has_module(p_sub_account_id, 'automations')
    OR app.has_module(p_sub_account_id, 'social'));
$$;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping the media bucket';
    RETURN;
  END IF;
  UPDATE storage.buckets SET file_size_limit = 52428800,
    allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/quicktime']
  WHERE id = 'media';
END;
$$;
--> statement-breakpoint

-- ── Tables ─────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.social_settings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.social_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- Token refreshes and status changes aren't audited; connecting, renaming and removing are.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF name, username, page_id OR DELETE ON public.social_accounts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.social_accounts FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF status, body, media, format, first_comment, scheduled_at, approval_status OR DELETE ON public.social_posts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.social_posts FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF status, body_override OR DELETE ON public.social_post_targets FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.social_post_targets FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.social_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.social_accounts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.social_posts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.social_post_targets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.social_settings, public.social_accounts, public.social_posts, public.social_post_targets FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON public.social_settings TO authenticated;
--> statement-breakpoint
-- The Page token is written when connecting but never read back by people (the worker reads it through the claim).
-- INSERT is table-wide (inserts name every column); the triggers below reset what only the server sets.
GRANT SELECT (id, agency_id, sub_account_id, platform, external_id, page_id, name, username, picture_url, status, last_error, connected_by, created_at, updated_at),
  INSERT, UPDATE (page_id, name, username, picture_url, encrypted_token, status, last_error, connected_by),
  DELETE ON public.social_accounts TO authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE,
  UPDATE (status, body, media, format, first_comment, scheduled_at, approval_status, approval_note, approval_requested_at)
  ON public.social_posts TO authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, sub_account_id, post_id, account_id, body_override, status, attempts, next_attempt_at, last_error, external_id, permalink, comment_status, posted_at, created_at, updated_at),
  INSERT, UPDATE (body_override, status, attempts, next_attempt_at, last_error),
  DELETE ON public.social_post_targets TO authenticated;
--> statement-breakpoint
CREATE POLICY social_settings_select ON public.social_settings FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'social'));
--> statement-breakpoint
CREATE POLICY social_settings_insert ON public.social_settings FOR INSERT TO authenticated WITH CHECK (app.can(sub_account_id, 'social.manage'));
--> statement-breakpoint
CREATE POLICY social_settings_update ON public.social_settings FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'social.manage')) WITH CHECK (app.can(sub_account_id, 'social.manage'));
--> statement-breakpoint
CREATE POLICY social_accounts_select ON public.social_accounts FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'social'));
--> statement-breakpoint
CREATE POLICY social_accounts_insert ON public.social_accounts FOR INSERT TO authenticated
  WITH CHECK (app.can(sub_account_id, 'social.manage') AND connected_by = auth.uid());
--> statement-breakpoint
CREATE POLICY social_accounts_update ON public.social_accounts FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'social.manage')) WITH CHECK (app.can(sub_account_id, 'social.manage'));
--> statement-breakpoint
CREATE POLICY social_accounts_delete ON public.social_accounts FOR DELETE TO authenticated USING (app.can(sub_account_id, 'social.manage'));
--> statement-breakpoint
CREATE POLICY social_posts_select ON public.social_posts FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'social'));
--> statement-breakpoint
CREATE POLICY social_posts_insert ON public.social_posts FOR INSERT TO authenticated
  WITH CHECK (app.can(sub_account_id, 'social.create') AND created_by = auth.uid());
--> statement-breakpoint
-- Writers edit; approvers (who may only approve) decide. app.social_post_rules says which change needs which key.
CREATE POLICY social_posts_update ON public.social_posts FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'social.create') OR app.can(sub_account_id, 'social.approve'))
  WITH CHECK (app.can(sub_account_id, 'social.create') OR app.can(sub_account_id, 'social.approve'));
--> statement-breakpoint
CREATE POLICY social_posts_delete ON public.social_posts FOR DELETE TO authenticated
  USING (app.can(sub_account_id, 'social.create') AND status <> 'publishing');
--> statement-breakpoint
CREATE POLICY social_post_targets_select ON public.social_post_targets FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'social'));
--> statement-breakpoint
CREATE POLICY social_post_targets_insert ON public.social_post_targets FOR INSERT TO authenticated WITH CHECK (app.can(sub_account_id, 'social.create'));
--> statement-breakpoint
CREATE POLICY social_post_targets_update ON public.social_post_targets FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'social.create')) WITH CHECK (app.can(sub_account_id, 'social.create'));
--> statement-breakpoint
CREATE POLICY social_post_targets_delete ON public.social_post_targets FOR DELETE TO authenticated USING (app.can(sub_account_id, 'social.create'));
--> statement-breakpoint

-- ── Alerts ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- p_kind 'social_approval_requested': the account's approvers (people in the client account with social.approve; when
-- there are none, agency people with it). 'social_approval_decided' / 'social_post_failed': the post's owner (when
-- the owner is gone: people with social.publish in the account). The signed-in person who caused it isn't told.
CREATE FUNCTION app.notify_social(p_post_id uuid, p_kind text, p_title text, p_body text) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p public.social_posts;
  v_users uuid[];
  v_n int;
BEGIN
  SELECT * INTO p FROM public.social_posts WHERE id = p_post_id;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p.sub_account_id AND s.status = 'active') THEN RETURN 0; END IF;
  IF p_kind = 'social_approval_requested' THEN
    SELECT array_agg(DISTINCT m.user_id) INTO v_users FROM public.memberships m
    WHERE m.agency_id = p.agency_id AND m.status = 'active' AND m.sub_account_id = p.sub_account_id AND app.membership_grants(m.id, 'social.approve');
    IF v_users IS NULL THEN
      SELECT array_agg(DISTINCT m.user_id) INTO v_users FROM public.memberships m
      WHERE m.agency_id = p.agency_id AND m.status = 'active' AND m.sub_account_id IS NULL AND app.membership_grants(m.id, 'social.approve');
    END IF;
  ELSIF p.created_by IS NOT NULL AND app.can_host_for(p.sub_account_id, p.created_by) THEN
    v_users := ARRAY[p.created_by];
  ELSE
    SELECT array_agg(DISTINCT m.user_id) INTO v_users FROM public.memberships m
    WHERE m.agency_id = p.agency_id AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = p.sub_account_id)
      AND app.membership_grants(m.id, 'social.publish');
  END IF;
  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  SELECT p.agency_id, p.sub_account_id, u, p_kind, left(p_title, 200), left(p_body, 2000), '/s/' || p.sub_account_id || '/social/' || p.id
  FROM unnest(coalesce(v_users, '{}'::uuid[])) u
  WHERE u IS DISTINCT FROM auth.uid();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.notify_social(uuid, text, text, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- ── The post's rules (signed-in people only; the worker's functions run without a user) ───────────────────────
--   * draft → pending_approval ("Send for approval", social.create) → scheduled (an approver approves) or back to
--     draft with approval 'rejected' (an approver rejects, with a note).
--   * Scheduling needs social.publish. When the account requires approval and the post isn't approved, only someone
--     with social.approve can schedule it: in the client account that's their approval; from the agency it's recorded
--     as an override.
--   * Changing the text, media, format or first comment drops an earlier approval (it was for other content).
--   * People never set publishing / posted / partial / failed. A failed or partial post can be fixed and scheduled
--     again (Retry); posted ones and ones being published can't be changed.
CREATE FUNCTION app.social_post_rules() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_needs boolean;
  v_create boolean;
  v_publish boolean;
  v_approve boolean;
  v_content boolean;
  v_old_status text := CASE WHEN TG_OP = 'UPDATE' THEN OLD.status ELSE NULL END;
BEGIN
  IF v_uid IS NULL THEN RETURN NEW; END IF;
  v_create := app.can(NEW.sub_account_id, 'social.create');
  v_publish := app.can(NEW.sub_account_id, 'social.publish');
  v_approve := app.can(NEW.sub_account_id, 'social.approve');
  SELECT coalesce(bool_or(s.require_approval), false) INTO v_needs FROM public.social_settings s WHERE s.sub_account_id = NEW.sub_account_id;

  IF TG_OP = 'UPDATE' AND OLD.status IN ('publishing', 'posted') THEN
    RAISE EXCEPTION 'This post is being published or already posted, so it can''t be changed.' USING ERRCODE = '55000';
  END IF;
  IF NEW.status NOT IN ('draft', 'pending_approval', 'scheduled') AND (TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status) THEN
    RAISE EXCEPTION 'Only the publisher marks posts as published or failed.' USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    v_content := true;
    NEW.approval_status := 'none'; NEW.approved_by := NULL; NEW.approved_at := NULL; NEW.published_at := NULL;
    NEW.approval_note := NULL; NEW.approval_requested_at := NULL;
  ELSE
    v_content := NEW.body IS DISTINCT FROM OLD.body OR NEW.media IS DISTINCT FROM OLD.media OR NEW.format IS DISTINCT FROM OLD.format
      OR NEW.first_comment IS DISTINCT FROM OLD.first_comment;
    IF (v_content OR NEW.scheduled_at IS DISTINCT FROM OLD.scheduled_at) AND NOT v_create THEN
      RAISE EXCEPTION 'You can approve or reject this post, but not change it.' USING ERRCODE = '42501';
    END IF;
    IF OLD.status = 'scheduled' AND NEW.status = 'scheduled' AND NEW.scheduled_at IS DISTINCT FROM OLD.scheduled_at AND NOT v_publish THEN
      RAISE EXCEPTION 'You can''t reschedule posts.' USING ERRCODE = '42501';
    END IF;
    -- Only approvers set or change the decision; the rules below fill it in.
    NEW.approved_by := OLD.approved_by; NEW.approved_at := OLD.approved_at;
    IF NEW.approval_status IS DISTINCT FROM OLD.approval_status AND NOT (NEW.approval_status = 'rejected' AND OLD.status = 'pending_approval' AND NEW.status = 'draft') THEN
      NEW.approval_status := OLD.approval_status;
    END IF;
    IF v_content AND NEW.approval_status IN ('approved', 'overridden', 'pending') THEN
      NEW.approval_status := 'none'; NEW.approved_by := NULL; NEW.approved_at := NULL;
    END IF;
  END IF;

  IF NEW.status = 'draft' THEN
    IF NEW.approval_status = 'rejected' AND v_old_status = 'pending_approval' THEN
      IF NOT v_approve THEN RAISE EXCEPTION 'You can''t reject posts.' USING ERRCODE = '42501'; END IF;
      NEW.approved_by := v_uid; NEW.approved_at := now();
    ELSIF NEW.approval_status = 'pending' THEN
      NEW.approval_status := 'none';
    END IF;
  ELSIF NEW.status = 'pending_approval' THEN
    IF NOT v_create THEN RAISE EXCEPTION 'You can''t send posts for approval.' USING ERRCODE = '42501'; END IF;
    IF v_old_status IS DISTINCT FROM 'pending_approval' OR v_content THEN
      NEW.approval_status := 'pending'; NEW.approval_requested_at := now(); NEW.approved_by := NULL; NEW.approved_at := NULL;
      IF v_old_status IS DISTINCT FROM 'pending_approval' THEN NEW.approval_note := NULL; END IF;
    END IF;
  ELSIF NEW.status = 'scheduled' THEN
    -- An approver approving a post sent to them may schedule it without social.publish.
    IF NOT v_publish AND NOT (v_approve AND v_old_status = 'pending_approval') THEN
      RAISE EXCEPTION 'You can''t schedule or publish posts.' USING ERRCODE = '42501';
    END IF;
    IF (coalesce(v_old_status = 'pending_approval', false) OR v_needs) AND NEW.approval_status NOT IN ('approved', 'overridden') THEN
      IF NOT v_approve THEN
        RAISE EXCEPTION 'This post needs approval before it can be scheduled. Send it for approval.' USING ERRCODE = '42501';
      END IF;
      NEW.approval_status := CASE WHEN app.is_agency_member(NEW.agency_id) AND NOT app.is_sub_account_member(NEW.sub_account_id) THEN 'overridden' ELSE 'approved' END;
      NEW.approved_by := v_uid; NEW.approved_at := now();
    END IF;
    IF NEW.scheduled_at IS NULL THEN NEW.scheduled_at := now(); END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.social_post_rules() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER social_post_rules BEFORE INSERT OR UPDATE ON public.social_posts FOR EACH ROW EXECUTE FUNCTION app.social_post_rules();
--> statement-breakpoint
-- Approval alerts, after the change: a request tells the approvers; a decision tells the owner.
CREATE FUNCTION app.social_post_alerts() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_by text;
  v_tz text;
  v_old_status text := CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END;
  v_old_requested timestamptz := CASE WHEN TG_OP = 'UPDATE' THEN OLD.approval_requested_at END;
BEGIN
  IF NEW.status = 'pending_approval' AND (v_old_status IS DISTINCT FROM 'pending_approval' OR NEW.approval_requested_at IS DISTINCT FROM v_old_requested) THEN
    SELECT s.timezone INTO v_tz FROM public.sub_accounts s WHERE s.id = NEW.sub_account_id;
    PERFORM app.notify_social(NEW.id, 'social_approval_requested', 'A social post is waiting for your approval',
      'A post' || coalesce(' planned for ' || to_char(NEW.scheduled_at AT TIME ZONE coalesce(v_tz, 'Asia/Kolkata'), 'DD Mon YYYY, HH12:MI AM'), '')
      || ' needs your approval before it goes live: "' || left(NEW.body, 140) || CASE WHEN char_length(NEW.body) > 140 THEN '…' ELSE '' END
      || '". Open it to approve or ask for changes.');
  ELSIF v_old_status = 'pending_approval' AND NEW.status IN ('scheduled', 'draft') THEN
    SELECT coalesce(nullif(p.full_name, ''), p.email) INTO v_by FROM public.profiles p WHERE p.id = auth.uid();
    PERFORM app.notify_social(NEW.id, 'social_approval_decided',
      CASE WHEN NEW.status = 'scheduled' THEN 'Your social post was approved' ELSE 'Changes requested on your social post' END,
      coalesce(v_by, 'An approver') || CASE WHEN NEW.status = 'scheduled' THEN ' approved your post. It''s scheduled.'
        ELSE ' asked for changes' || coalesce(': "' || NEW.approval_note || '"', '.') END);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.social_post_alerts() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER social_post_alerts AFTER INSERT OR UPDATE OF status, approval_requested_at ON public.social_posts FOR EACH ROW EXECUTE FUNCTION app.social_post_alerts();
--> statement-breakpoint

-- Targets (signed-in people with social.create): add, remove or edit an account's text while the post can still
-- change; a failed one can be put back in the queue. Everything else is the worker's.
CREATE FUNCTION app.social_target_rules() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_post_status text;
  r public.social_post_targets := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
BEGIN
  IF auth.uid() IS NULL THEN RETURN r; END IF;
  SELECT p.status INTO v_post_status FROM public.social_posts p WHERE p.id = r.post_id;
  IF TG_OP = 'DELETE' THEN
    IF v_post_status = 'publishing' OR OLD.status = 'publishing' THEN
      RAISE EXCEPTION 'This post is being published.' USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF v_post_status NOT IN ('draft', 'pending_approval', 'scheduled', 'failed') THEN
      RAISE EXCEPTION 'Accounts can''t be added to this post any more.' USING ERRCODE = '55000';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.social_accounts a WHERE a.id = NEW.account_id AND a.sub_account_id = NEW.sub_account_id) THEN
      RAISE EXCEPTION 'That account isn''t connected here.' USING ERRCODE = '42501';
    END IF;
    NEW.status := 'pending'; NEW.attempts := 0; NEW.next_attempt_at := NULL; NEW.last_error := NULL; NEW.locked_until := NULL;
    NEW.state := '{}'::jsonb; NEW.external_id := NULL; NEW.permalink := NULL; NEW.comment_status := NULL; NEW.posted_at := NULL;
    RETURN NEW;
  END IF;
  IF NEW.body_override IS DISTINCT FROM OLD.body_override AND (v_post_status IN ('publishing', 'posted') OR OLD.status IN ('publishing', 'posted')) THEN
    RAISE EXCEPTION 'This account''s post is published or being published.' USING ERRCODE = '55000';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status OR NEW.attempts IS DISTINCT FROM OLD.attempts OR NEW.next_attempt_at IS DISTINCT FROM OLD.next_attempt_at OR NEW.last_error IS DISTINCT FROM OLD.last_error THEN
    -- Re-queueing doesn't publish anything: the post still has to be scheduled (social.publish or an approver).
    IF NOT (OLD.status = 'failed' AND NEW.status = 'pending') THEN
      RAISE EXCEPTION 'Only a failed account can be tried again.' USING ERRCODE = '42501';
    END IF;
    NEW.attempts := 0; NEW.next_attempt_at := NULL; NEW.last_error := NULL; NEW.state := '{}'::jsonb; NEW.locked_until := NULL;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.social_target_rules() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER social_target_rules BEFORE INSERT OR UPDATE OR DELETE ON public.social_post_targets FOR EACH ROW EXECUTE FUNCTION app.social_target_rules();
--> statement-breakpoint

-- ── Publishing (the worker, as app_service) ───────────────────────────────────────────────────────────────────
-- Claims due targets: pending ones whose post is scheduled for now or earlier and whose retry time has come, and ones
-- a worker claimed but didn't finish within 10 minutes. Each is locked for 10 minutes. p_post_id: only that post
-- ("Post now"). Returns what publishing needs, with the account's encrypted Page token and how many posts went out on
-- that account in the last 24 hours (Instagram's limit).
CREATE FUNCTION app.social_publish_claim(p_limit int, p_post_id uuid DEFAULT NULL)
RETURNS TABLE (target_id uuid, post_id uuid, agency_id uuid, sub_account_id uuid, account_id uuid, platform text, external_id text, page_id text,
  account_name text, encrypted_token text, body text, media jsonb, format text, first_comment text, attempts int, state jsonb, posted_24h int)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT t.id FROM public.social_post_targets t
    JOIN public.social_posts p ON p.id = t.post_id
    JOIN public.sub_accounts s ON s.id = t.sub_account_id AND s.status = 'active'
    WHERE p.status IN ('scheduled', 'publishing') AND p.scheduled_at <= now()
      AND (p_post_id IS NULL OR p.id = p_post_id)
      AND ((t.status = 'pending' AND (t.next_attempt_at IS NULL OR t.next_attempt_at <= now()))
        OR (t.status = 'publishing' AND t.locked_until < now()))
    ORDER BY p.scheduled_at, t.id
    LIMIT greatest(1, least(coalesce(p_limit, 10), 50))
    FOR UPDATE OF t SKIP LOCKED),
  claimed AS (
    UPDATE public.social_post_targets t SET status = 'publishing', locked_until = now() + interval '10 minutes'
    FROM due WHERE t.id = due.id
    RETURNING t.*),
  posts AS (
    UPDATE public.social_posts p SET status = 'publishing'
    WHERE p.id IN (SELECT c.post_id FROM claimed c) AND p.status = 'scheduled'
    RETURNING p.id)
  SELECT c.id, c.post_id, c.agency_id, c.sub_account_id, c.account_id, a.platform, a.external_id, a.page_id, a.name, a.encrypted_token,
    coalesce(nullif(c.body_override, ''), p.body), p.media, p.format, p.first_comment, c.attempts::int, c.state,
    (SELECT count(*)::int FROM public.social_post_targets x WHERE x.account_id = c.account_id AND x.status = 'posted' AND x.posted_at > now() - interval '24 hours')
  FROM claimed c
  JOIN public.social_posts p ON p.id = c.post_id
  JOIN public.social_accounts a ON a.id = c.account_id
  LEFT JOIN posts ON posts.id = p.id;
END; $$;
--> statement-breakpoint
-- Records what happened to a claimed target:
--   posted (p_external_id, p_permalink; p_comment_status: the first comment's result),
--   wait   (Meta is still processing, or Instagram's limit is reached: try again after p_delay_seconds; not an attempt),
--   retry  (a failure worth another go after p_delay_seconds; counts as an attempt),
--   failed (gives up).
-- p_account_error: the account's token stopped working (it's marked so the team reconnects it). Then works out the
-- post's status, tells the owner when it failed (fully or partly), and returns the post's status.
CREATE FUNCTION app.social_target_result(p_target_id uuid, p_outcome text, p_error text, p_external_id text, p_permalink text,
  p_state jsonb, p_delay_seconds int, p_comment_status text, p_account_error boolean)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  t public.social_post_targets;
  v_old text;
  v_new text;
  v_pending int; v_posted int; v_failed int;
BEGIN
  IF p_outcome NOT IN ('posted', 'wait', 'retry', 'failed') THEN RAISE EXCEPTION 'unknown outcome %', p_outcome USING ERRCODE = '22023'; END IF;
  SELECT * INTO t FROM public.social_post_targets WHERE id = p_target_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.social_post_targets SET
    status = CASE p_outcome WHEN 'posted' THEN 'posted' WHEN 'failed' THEN 'failed' ELSE 'pending' END,
    attempts = least(50, attempts + CASE WHEN p_outcome IN ('retry', 'failed') THEN 1 ELSE 0 END),
    next_attempt_at = CASE WHEN p_outcome IN ('wait', 'retry') THEN now() + make_interval(secs => greatest(5, least(coalesce(p_delay_seconds, 60), 86400))) ELSE NULL END,
    locked_until = NULL,
    last_error = CASE WHEN p_outcome = 'posted' THEN NULL WHEN p_outcome = 'wait' THEN coalesce(left(p_error, 500), last_error) ELSE left(coalesce(p_error, 'Publishing failed.'), 500) END,
    state = CASE WHEN p_outcome IN ('posted', 'failed') THEN '{}'::jsonb ELSE coalesce(p_state, state) END,
    external_id = CASE WHEN p_outcome = 'posted' THEN left(p_external_id, 100) ELSE external_id END,
    permalink = CASE WHEN p_outcome = 'posted' AND p_permalink ~ '^https://' THEN left(p_permalink, 1000) ELSE permalink END,
    comment_status = CASE WHEN p_outcome = 'posted' AND p_comment_status IN ('posted', 'failed') THEN p_comment_status ELSE comment_status END,
    posted_at = CASE WHEN p_outcome = 'posted' THEN now() ELSE posted_at END
  WHERE id = p_target_id;
  IF p_outcome = 'posted' THEN
    UPDATE public.social_accounts SET status = 'connected', last_error = NULL WHERE id = t.account_id AND status <> 'connected';
  ELSIF p_account_error THEN
    UPDATE public.social_accounts SET status = 'error', last_error = left(coalesce(p_error, 'Reconnect this account.'), 500) WHERE id = t.account_id;
  END IF;

  SELECT p.status INTO v_old FROM public.social_posts p WHERE p.id = t.post_id FOR UPDATE;
  SELECT count(*) FILTER (WHERE x.status IN ('pending', 'publishing')), count(*) FILTER (WHERE x.status = 'posted'), count(*) FILTER (WHERE x.status = 'failed')
    INTO v_pending, v_posted, v_failed FROM public.social_post_targets x WHERE x.post_id = t.post_id;
  v_new := CASE WHEN v_pending > 0 THEN 'publishing' WHEN v_failed = 0 THEN 'posted' WHEN v_posted > 0 THEN 'partial' ELSE 'failed' END;
  IF v_old IN ('scheduled', 'publishing') AND v_new IS DISTINCT FROM v_old THEN
    UPDATE public.social_posts SET status = v_new, published_at = CASE WHEN v_posted > 0 THEN coalesce(published_at, now()) ELSE published_at END WHERE id = t.post_id;
    IF v_new IN ('partial', 'failed') THEN
      PERFORM app.notify_social(t.post_id, 'social_post_failed',
        CASE WHEN v_new = 'failed' THEN 'A social post failed to publish' ELSE 'A social post went out on only some accounts' END,
        CASE WHEN v_new = 'failed' THEN 'Your post couldn''t be published' ELSE 'Your post was published on ' || v_posted || ' of ' || (v_posted + v_failed) || ' accounts' END
        || '. Last error: ' || coalesce(left(p_error, 300), 'unknown') || '. Open it to fix the problem and try again.');
    END IF;
  ELSE
    v_new := v_old;
  END IF;
  RETURN v_new;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.social_publish_claim(int, uuid), app.social_target_result(uuid, text, text, text, text, jsonb, int, text, boolean) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.social_publish_claim(int, uuid), app.social_target_result(uuid, text, text, text, text, jsonb, int, text, boolean) TO app_service;
