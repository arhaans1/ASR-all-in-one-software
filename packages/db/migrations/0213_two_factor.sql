-- Two-step sign-in (docs/ARCHITECTURE.md "Two-step sign-in"): has the signed-in person a verified
-- second factor (an authenticator app)? The proxy asks on password-level (aal1) sessions and sends
-- people who have one to /auth/mfa. Read from Supabase Auth's own table, so an edited session cookie
-- can't hide a factor. Only about the caller.

CREATE FUNCTION app.mfa_required() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id = auth.uid() AND f.status::text = 'verified');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.mfa_required() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.mfa_required() TO authenticated;
