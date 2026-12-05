-- has_module runs once per row in every module's RLS policy. It now asks app.can() first: for the people who use the
-- account that answers true and skips the platform support lookup, which made up about 40% of each call. The result
-- is the same: both sides are plain booleans that are never null, so only the order of evaluation changes.
CREATE OR REPLACE FUNCTION app.has_module(p_sub_account_id uuid, p_module text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT app.can(p_sub_account_id, p_module || '.view') OR (app.platform_sub_access(p_sub_account_id) AND app.key_features_enabled(p_sub_account_id, p_module || '.view', p_module)));
END
$function$;
