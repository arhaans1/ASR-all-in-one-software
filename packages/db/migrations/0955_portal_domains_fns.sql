-- Portal domains (docs/COURSES.md "Portal domain"), Courses & Community Phase 4.
--
-- app.resolve_domain also returns the domain's purpose (0954): 'site' (published pages, as before) or 'portal' (the
-- member portal at the domain's root). The extra column can't be added in place, so the function is dropped and created
-- again in this one transaction with the same body, security and grants; callers read its columns by name, so the code
-- that is live today keeps working. Additive.

DROP FUNCTION app.resolve_domain(text);
--> statement-breakpoint
CREATE FUNCTION app.resolve_domain(p_hostname text)
 RETURNS TABLE(sub_account_id uuid, home_slug text, purpose text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT d.sub_account_id, p.slug, d.purpose
  FROM public.domains d
  LEFT JOIN public.pages p ON p.id = d.home_page_id
  WHERE d.hostname = lower(p_hostname) AND app.sub_account_live(d.sub_account_id);
$function$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.resolve_domain(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.resolve_domain(text) TO anon, authenticated;
--> statement-breakpoint
-- The Courses & Community area's Domain tab (account admins) shows the portal's domain to admins without Pages &
-- websites too. An extra SELECT policy (policies are OR'd), so domains_select is unchanged; writing was already
-- domains_write (can_manage_sub_account).
CREATE POLICY domains_select_portal ON public.domains FOR SELECT TO authenticated
  USING (purpose = 'portal' AND app.can_manage_sub_account(sub_account_id));
