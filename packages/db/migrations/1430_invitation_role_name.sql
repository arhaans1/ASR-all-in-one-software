-- The invite page (/invite/<token>) names the invited role: a custom role's own name when the invitation names one
-- (invitations.role_id), the same as Team → Pending invitations. Kept apart from app.get_invitation so its return
-- type, which the deployed app reads, stays as it is. Same rules: signed in, and only for the link's own token.
CREATE FUNCTION app.invitation_role_name(p_token text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.name
  FROM public.invitations i
  JOIN public.roles r ON r.id = i.role_id
  WHERE auth.uid() IS NOT NULL
    AND i.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.invitation_role_name(text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.invitation_role_name(text) TO authenticated;
