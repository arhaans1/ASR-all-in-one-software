-- Self-service sign-in email change (docs/ARCHITECTURE.md "Changing your sign-in email"). The change itself is Supabase
-- Auth's secure email change (a confirmation link to the new address, and to the current one too); these functions only
-- answer the person about their own account, cancel their own pending change, and record requests and confirmations.
-- Nobody can change someone else's email.

-- Whether someone else already signs in with this address (any case). Only for the signed-in person's own change, so
-- the form can say so before Supabase is asked.
CREATE FUNCTION app.email_change_taken(p_email text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM auth.users u WHERE lower(u.email) = lower(btrim(p_email)) AND u.id <> auth.uid()
  );
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.email_change_taken(text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.email_change_taken(text) TO authenticated;
--> statement-breakpoint

-- The signed-in person's own email change that's waiting for confirmation: the new address and when the last
-- confirmation email went out. Not while someone is viewing as them ("log in as").
CREATE FUNCTION app.my_pending_email_change() RETURNS TABLE (new_email text, sent_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT u.email_change, u.email_change_sent_at FROM auth.users u
  WHERE u.id = auth.uid() AND coalesce(u.email_change, '') <> '' AND app.impersonator_id() IS NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.my_pending_email_change() FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.my_pending_email_change() TO authenticated;
--> statement-breakpoint

-- Cancels the signed-in person's own pending email change: the links already sent stop working and they keep signing
-- in with their current address. Returns whether there was one. Not while someone is viewing as them.
CREATE FUNCTION app.cancel_email_change() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_n int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  IF app.impersonator_id() IS NOT NULL THEN RAISE EXCEPTION 'They change their own sign-in email.' USING ERRCODE = '42501'; END IF;
  UPDATE auth.users
     SET email_change = '', email_change_token_new = '', email_change_token_current = '', email_change_confirm_status = 0
   WHERE id = v_uid AND coalesce(email_change, '') <> '';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM auth.one_time_tokens WHERE user_id = v_uid AND token_type::text IN ('email_change_token_new', 'email_change_token_current');
  RETURN v_n > 0;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.cancel_email_change() FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.cancel_email_change() TO authenticated;
--> statement-breakpoint

-- One audit_log row per place the person works (agency team or client account), so each agency's Activity shows it;
-- one row without an agency when they work nowhere yet.
CREATE FUNCTION app.log_email_change(p_user uuid, p_action text, p_metadata jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.audit_log (agency_id, sub_account_id, actor_user_id, action, entity_type, entity_id, metadata)
  SELECT DISTINCT m.agency_id, m.sub_account_id, p_user, p_action, 'profiles', p_user, p_metadata
    FROM public.memberships m WHERE m.user_id = p_user;
  IF NOT FOUND THEN
    INSERT INTO public.audit_log (actor_user_id, action, entity_type, entity_id, metadata)
    VALUES (p_user, p_action, 'profiles', p_user, p_metadata);
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.log_email_change(uuid, text, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint

-- After Supabase Auth records a request (email_change set), a cancel (cleared) or the confirmation (email changed):
-- an audit entry, and on confirmation the person's open invitations follow them to the new address (profiles get it
-- from sync_profile_email). Never blocks the sign-in change itself: anything that fails here is only a warning.
CREATE FUNCTION app.on_email_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_new text := lower(btrim(NEW.email));
  v_old text := lower(btrim(OLD.email));
BEGIN
  BEGIN
    IF NEW.email IS DISTINCT FROM OLD.email AND NEW.email IS NOT NULL THEN
      PERFORM app.log_email_change(NEW.id, 'email_change_confirmed', jsonb_build_object('from', OLD.email, 'to', NEW.email));
      IF v_old IS NOT NULL AND v_old <> v_new THEN
        UPDATE public.invitations SET email = v_new
         WHERE lower(email) = v_old AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now();
        UPDATE public.platform_admin_invites SET email = v_new
         WHERE email = v_old AND accepted_at IS NULL AND revoked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.platform_admin_invites o WHERE o.email = v_new AND o.accepted_at IS NULL AND o.revoked_at IS NULL);
      END IF;
    ELSIF coalesce(NEW.email_change, '') <> coalesce(OLD.email_change, '') THEN
      IF coalesce(NEW.email_change, '') <> '' THEN
        PERFORM app.log_email_change(NEW.id, 'email_change_requested', jsonb_build_object('from', NEW.email, 'to', NEW.email_change));
      ELSE
        PERFORM app.log_email_change(NEW.id, 'email_change_cancelled', jsonb_build_object('from', NEW.email, 'to', OLD.email_change));
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'email change follow-up for % failed: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_email_change() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER on_email_change AFTER UPDATE OF email, email_change ON auth.users
FOR EACH ROW WHEN (OLD.email IS DISTINCT FROM NEW.email OR OLD.email_change IS DISTINCT FROM NEW.email_change)
EXECUTE FUNCTION app.on_email_change();
