-- Automation steps "Remove course access" and "Remove community access" (GHL's membership "Revoke access"): e.g. a
-- failed payment, a few days' grace, then access goes. Run by the automations runner (app_service), keyed by the
-- running enrollment, only for a course / community of the same client account. Taking away a bundle also takes
-- away the courses only it gave (the bundle_access trigger). Each returns true when access was taken away now.
CREATE FUNCTION app.workflow_revoke_course(p_id uuid, p_course_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n int;
BEGIN
  UPDATE public.course_enrollments ce SET status = 'revoked'
  FROM public.workflow_enrollments e
  WHERE e.id = p_id AND ce.contact_id = e.contact_id AND ce.course_id = p_course_id
    AND ce.sub_account_id = e.sub_account_id AND ce.status = 'active';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n > 0;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.workflow_revoke_community(p_id uuid, p_community_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n int;
BEGIN
  UPDATE public.community_members m SET status = 'removed'
  FROM public.workflow_enrollments e
  WHERE e.id = p_id AND m.contact_id = e.contact_id AND m.community_id = p_community_id
    AND m.sub_account_id = e.sub_account_id AND m.status = 'active';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n > 0;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_revoke_course(uuid, uuid), app.workflow_revoke_community(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_revoke_course(uuid, uuid), app.workflow_revoke_community(uuid, uuid) TO app_service;
