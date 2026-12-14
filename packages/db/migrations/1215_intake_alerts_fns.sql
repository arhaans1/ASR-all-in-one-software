-- Intake submitted alert (docs/ONBOARDING-REVAMP.md "Intake submitted alert"):
--   * When a client account's onboarding form becomes submitted (the first time, not when an answer is corrected later),
--     the team's bell rings: the people assigned to the account (agency staff on it and the newest open project's
--     manager), else the agency's owners and admins. The row is marked alert_due for the every-minute tick.
--   * app.intake_alert_emails_claim (app_service): the tick takes the due forms and emails the agency's own address (its
--     support email, else its owners) and the addresses in agency_alert_settings.
--   * agency_alert_settings: agency members read it, owners change it; addresses are checked and tidied by a trigger.

ALTER TABLE public.agency_alert_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.agency_alert_settings FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.agency_alert_settings TO authenticated;
--> statement-breakpoint
CREATE POLICY agency_alert_settings_select ON public.agency_alert_settings FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY agency_alert_settings_insert ON public.agency_alert_settings FOR INSERT TO authenticated
  WITH CHECK (app.is_agency_owner(agency_id));
--> statement-breakpoint
CREATE POLICY agency_alert_settings_update ON public.agency_alert_settings FOR UPDATE TO authenticated
  USING (app.is_agency_owner(agency_id)) WITH CHECK (app.is_agency_owner(agency_id));
--> statement-breakpoint
CREATE POLICY agency_alert_settings_delete ON public.agency_alert_settings FOR DELETE TO authenticated
  USING (app.is_agency_owner(agency_id));
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_alert_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.agency_alert_settings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- Alert email addresses: trimmed, lower case, no repeats (first one kept), each a plain address of at most 254
-- characters, at most 10.
CREATE FUNCTION app.agency_alert_settings_clean() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_bad text;
BEGIN
  NEW.emails := coalesce((
    SELECT array_agg(e ORDER BY first_at) FROM (
      SELECT lower(btrim(x)) AS e, min(i) AS first_at
      FROM unnest(coalesce(NEW.emails, '{}'::text[])) WITH ORDINALITY AS u(x, i)
      WHERE btrim(coalesce(x, '')) <> ''
      GROUP BY lower(btrim(x))
    ) d), '{}'::text[]);
  SELECT e INTO v_bad FROM unnest(NEW.emails) e
  WHERE char_length(e) > 254 OR e !~ '^[^@\s<>,;"]+@[^@\s<>,;"]+\.[^@\s<>,;"]+$' LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'not a valid email address: %', left(v_bad, 80) USING ERRCODE = '22023';
  END IF;
  IF cardinality(NEW.emails) > 10 THEN
    RAISE EXCEPTION 'at most 10 alert email addresses' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.agency_alert_settings_clean() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER clean_emails BEFORE INSERT OR UPDATE ON public.agency_alert_settings FOR EACH ROW EXECUTE FUNCTION app.agency_alert_settings_clean();
--> statement-breakpoint

-- The form became submitted. BEFORE: mark it for the email tick (on an upsert the proposed row is thrown away, so this
-- has no other effect). AFTER: ring the team's bell (only rows really written; an unread one isn't repeated).
CREATE FUNCTION app.intake_submitted_alert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s public.sub_accounts%ROWTYPE;
  v_users uuid[];
BEGIN
  IF NEW.status <> 'submitted' OR (TG_OP = 'UPDATE' AND OLD.status = 'submitted') THEN
    RETURN NEW;
  END IF;
  IF TG_WHEN = 'BEFORE' THEN
    NEW.alert_due := true;
    RETURN NEW;
  END IF;

  SELECT * INTO s FROM public.sub_accounts WHERE id = NEW.sub_account_id;
  IF NOT FOUND OR s.deleted_at IS NOT NULL OR s.kind <> 'client' THEN
    RETURN NEW;
  END IF;
  -- The people on the account: agency staff assigned to it, and the newest open project's manager.
  SELECT array_agg(DISTINCT u) INTO v_users FROM (
    SELECT m.user_id AS u FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
    WHERE m.agency_id = s.agency_id AND m.sub_account_id = s.id AND m.status = 'active' AND r.level = 'agency'
    UNION
    SELECT p.operator_id FROM (
      SELECT pr.operator_id FROM public.projects pr
      WHERE pr.sub_account_id = s.id AND pr.status NOT IN ('closed', 'archived')
      ORDER BY pr.created_at DESC LIMIT 1
    ) p
    WHERE p.operator_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
      WHERE m.agency_id = s.agency_id AND m.user_id = p.operator_id AND m.status = 'active' AND r.level = 'agency'
        AND (m.sub_account_id IS NULL OR m.sub_account_id = s.id))
  ) x;
  -- Nobody assigned: the agency's owners and admins.
  IF v_users IS NULL THEN
    SELECT array_agg(DISTINCT m.user_id) INTO v_users FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
    WHERE m.agency_id = s.agency_id AND m.sub_account_id IS NULL AND m.status = 'active' AND r.key IN ('agency_owner', 'agency_admin');
  END IF;
  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link, email)
  SELECT s.agency_id, s.id, u, 'intake_submitted',
    left(s.name || ' submitted their onboarding form', 200),
    'Their answers and files are in. Open their responses to review them.',
    '/s/' || s.id || '/dashboard/onboarding?view=responses',
    false
  FROM unnest(coalesce(v_users, '{}'::uuid[])) u
  WHERE NOT EXISTS (
    SELECT 1 FROM public.team_notifications n
    WHERE n.user_id = u AND n.sub_account_id = s.id AND n.kind = 'intake_submitted' AND n.read_at IS NULL);
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.intake_submitted_alert() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER intake_submitted_mark BEFORE INSERT OR UPDATE OF status ON public.client_intake
  FOR EACH ROW EXECUTE FUNCTION app.intake_submitted_alert();
--> statement-breakpoint
CREATE TRIGGER intake_submitted_alert AFTER INSERT OR UPDATE OF status ON public.client_intake
  FOR EACH ROW EXECUTE FUNCTION app.intake_submitted_alert();
--> statement-breakpoint

-- The tick: takes the forms waiting for their email (clearing the mark) with who gets it: the agency's own address
-- (its support email, else its owners' sign-in emails) and its alert emails, lower case, no repeats. A deleted account's
-- mark is cleared with no one to email.
CREATE FUNCTION app.intake_alert_emails_claim(p_limit int)
RETURNS TABLE (intake_id uuid, sub_account_id uuid, account_name text, agency_id uuid, agency_name text, branding jsonb,
               submitted_at timestamptz, emails text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT i.id FROM public.client_intake i WHERE i.alert_due
    ORDER BY i.submitted_at NULLS FIRST
    LIMIT greatest(1, least(coalesce(p_limit, 20), 100))
    FOR UPDATE OF i SKIP LOCKED
  ), claimed AS (
    UPDATE public.client_intake i SET alert_due = false FROM due WHERE i.id = due.id
    RETURNING i.id, i.agency_id, i.sub_account_id, i.submitted_at
  )
  SELECT c.id, s.id, s.name, a.id, a.name, a.branding, c.submitted_at,
    coalesce((
      SELECT array_agg(DISTINCT lower(btrim(r.email))) FROM (
        SELECT ss.support_email AS email FROM public.agency_support_settings ss
        WHERE ss.agency_id = a.id AND ss.support_email IS NOT NULL
        UNION ALL
        SELECT p.email FROM public.memberships m JOIN public.roles ro ON ro.id = m.role_id JOIN public.profiles p ON p.id = m.user_id
        WHERE m.agency_id = a.id AND m.sub_account_id IS NULL AND m.status = 'active' AND ro.key = 'agency_owner' AND p.email IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM public.agency_support_settings ss WHERE ss.agency_id = a.id AND ss.support_email IS NOT NULL)
        UNION ALL
        SELECT e FROM public.agency_alert_settings al, unnest(al.emails) e WHERE al.agency_id = a.id
      ) r WHERE btrim(coalesce(r.email, '')) <> ''), '{}'::text[])
  FROM claimed c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id
  JOIN public.agencies a ON a.id = c.agency_id
  WHERE s.deleted_at IS NULL AND a.deleted_at IS NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.intake_alert_emails_claim(int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.intake_alert_emails_claim(int) TO app_service;
