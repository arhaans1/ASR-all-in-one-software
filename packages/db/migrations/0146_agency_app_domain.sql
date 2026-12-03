-- Agency white-label app domain (branding.appDomain, e.g. app.youragency.com): the app runs there
-- with the agency's own login page. One agency per hostname, and never a client's page domain too.
CREATE UNIQUE INDEX agencies_app_domain_key ON public.agencies ((lower(branding ->> 'appDomain'))) WHERE branding ? 'appDomain';
--> statement-breakpoint

-- A hostname is either an agency's app domain or a client's page domain, not both.
CREATE FUNCTION app.check_app_domain_free() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'agencies' THEN
    IF NEW.branding ? 'appDomain' AND (TG_OP = 'INSERT' OR NEW.branding ->> 'appDomain' IS DISTINCT FROM OLD.branding ->> 'appDomain')
       AND EXISTS (SELECT 1 FROM public.domains d WHERE d.hostname = lower(NEW.branding ->> 'appDomain')) THEN
      RAISE EXCEPTION 'hostname already used for client pages' USING ERRCODE = '23505';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM public.agencies a WHERE lower(a.branding ->> 'appDomain') = lower(NEW.hostname)) THEN
    RAISE EXCEPTION 'hostname already used as an app domain' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER app_domain_free BEFORE INSERT OR UPDATE OF branding ON public.agencies
FOR EACH ROW EXECUTE FUNCTION app.check_app_domain_free();
--> statement-breakpoint
CREATE TRIGGER app_domain_free BEFORE INSERT OR UPDATE OF hostname ON public.domains
FOR EACH ROW EXECUTE FUNCTION app.check_app_domain_free();
--> statement-breakpoint

-- For the sign-in page (visitors): whose app domain this is, with their name and brand.
CREATE FUNCTION app.resolve_app_domain(p_hostname text)
RETURNS TABLE (agency_id uuid, name text, logo_url text, primary_color text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.name, a.branding ->> 'logoUrl', a.branding ->> 'primaryColor'
  FROM public.agencies a
  WHERE lower(a.branding ->> 'appDomain') = lower(p_hostname) AND a.branding ? 'appDomain';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.check_app_domain_free(), app.resolve_app_domain(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.resolve_app_domain(text) TO anon, authenticated;
