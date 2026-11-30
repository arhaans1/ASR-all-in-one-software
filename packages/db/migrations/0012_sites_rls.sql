-- Pages and bring-your-own AI keys.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.pages
FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.pages
FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.pages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY pages_all ON public.pages FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'funnels')) WITH CHECK (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.ai_credentials
FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.ai_credentials
FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.ai_credentials ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Managers add, replace and remove keys; nobody can read the encrypted key back through the API.
CREATE POLICY ai_credentials_all ON public.ai_credentials FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.ai_credentials FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, sub_account_id, provider, model, key_hint, created_by, created_at, updated_at),
  INSERT, UPDATE, DELETE ON public.ai_credentials TO authenticated;
--> statement-breakpoint

-- The server decrypts a key only for someone who may build pages in that client account.
CREATE FUNCTION app.get_ai_credential(p_sub_account_id uuid, p_provider text)
RETURNS TABLE (provider text, model text, encrypted_key text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.has_module(p_sub_account_id, 'funnels') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT c.provider, c.model, c.encrypted_key FROM public.ai_credentials c
    WHERE c.sub_account_id = p_sub_account_id AND (p_provider IS NULL OR c.provider = p_provider)
    ORDER BY c.updated_at DESC
    LIMIT 1;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_ai_credential(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_ai_credential(uuid, text) TO authenticated;
--> statement-breakpoint

-- Public pages: visitors (the anon role) read only published content, through this function.
CREATE FUNCTION app.get_published_page(p_sub_account_id uuid, p_slug text)
RETURNS TABLE (id uuid, title text, content jsonb, published_at timestamptz, sub_account_name text, branding jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id, p.title, p.published_content, p.published_at, s.name, a.branding
  FROM public.pages p
  JOIN public.sub_accounts s ON s.id = p.sub_account_id
  JOIN public.agencies a ON a.id = p.agency_id
  WHERE p.sub_account_id = p_sub_account_id AND p.slug = p_slug AND p.published_content IS NOT NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_published_page(uuid, text) FROM public;
--> statement-breakpoint
-- Trigger-only function; nobody needs to call it directly.
REVOKE ALL ON FUNCTION app.set_updated_at() FROM public;
--> statement-breakpoint
GRANT USAGE ON SCHEMA app TO anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_published_page(uuid, text) TO anon, authenticated;
--> statement-breakpoint

-- The app's database login may act as a visitor for public pages (it already may act as a user).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_server') THEN
    GRANT anon TO app_server;
  END IF;
END;
$$;
