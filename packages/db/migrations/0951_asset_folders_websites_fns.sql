-- Folders for the Funnels and Websites lists, and websites (docs/FUNNELS.md "Folders" and "Websites").
-- Everyone who can open Pages & funnels reads them; people who can edit pages (funnels.edit) create, rename, move and
-- delete them. Moving a funnel into a folder writes funnels, which stays admin-only (funnels_write).

-- Folder columns: deleting a folder keeps what was in it (the column goes back to null, nothing else changes).
ALTER TABLE public.funnels ADD CONSTRAINT funnels_folder_fk FOREIGN KEY (folder_id, sub_account_id)
  REFERENCES public.asset_folders (id, sub_account_id) ON DELETE SET NULL (folder_id);
--> statement-breakpoint
ALTER TABLE public.websites ADD CONSTRAINT websites_folder_fk FOREIGN KEY (folder_id, sub_account_id)
  REFERENCES public.asset_folders (id, sub_account_id) ON DELETE SET NULL (folder_id);
--> statement-breakpoint
ALTER TABLE public.pages ADD CONSTRAINT pages_site_folder_fk FOREIGN KEY (site_folder_id, sub_account_id)
  REFERENCES public.asset_folders (id, sub_account_id) ON DELETE SET NULL (site_folder_id);
--> statement-breakpoint
ALTER TABLE public.asset_folders ADD CONSTRAINT asset_folders_parent_fk FOREIGN KEY (parent_id, sub_account_id)
  REFERENCES public.asset_folders (id, sub_account_id) ON DELETE SET NULL (parent_id);
--> statement-breakpoint
-- A site's page folders go with the site.
ALTER TABLE public.asset_folders ADD CONSTRAINT asset_folders_website_fk FOREIGN KEY (website_id, sub_account_id)
  REFERENCES public.websites (id, sub_account_id) ON DELETE CASCADE;
--> statement-breakpoint
-- Deleting a website keeps its pages (they go to no site); its domain and home page are only references.
ALTER TABLE public.pages ADD CONSTRAINT pages_website_fk FOREIGN KEY (website_id, sub_account_id)
  REFERENCES public.websites (id, sub_account_id) ON DELETE SET NULL (website_id);
--> statement-breakpoint
ALTER TABLE public.websites ADD CONSTRAINT websites_domain_fk FOREIGN KEY (domain_id, sub_account_id)
  REFERENCES public.domains (id, sub_account_id) ON DELETE SET NULL (domain_id);
--> statement-breakpoint
ALTER TABLE public.websites ADD CONSTRAINT websites_home_page_fk FOREIGN KEY (home_page_id, sub_account_id)
  REFERENCES public.pages (id, sub_account_id) ON DELETE SET NULL (home_page_id);
--> statement-breakpoint
CREATE INDEX asset_folders_sub_account_idx ON public.asset_folders (sub_account_id, kind);
--> statement-breakpoint
CREATE INDEX websites_sub_account_idx ON public.websites (sub_account_id, folder_id);
--> statement-breakpoint
CREATE INDEX pages_site_folder_idx ON public.pages (site_folder_id) WHERE site_folder_id IS NOT NULL;
--> statement-breakpoint

ALTER TABLE public.asset_folders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY asset_folders_select ON public.asset_folders FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
CREATE POLICY asset_folders_write ON public.asset_folders FOR ALL TO authenticated
  USING (app.can(sub_account_id, 'funnels.edit')) WITH CHECK (app.can(sub_account_id, 'funnels.edit'));
--> statement-breakpoint
REVOKE ALL ON public.asset_folders FROM anon;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.asset_folders FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.asset_folders FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

ALTER TABLE public.websites ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY websites_select ON public.websites FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
CREATE POLICY websites_write ON public.websites FOR ALL TO authenticated
  USING (app.can(sub_account_id, 'funnels.edit')) WITH CHECK (app.can(sub_account_id, 'funnels.edit'));
--> statement-breakpoint
REVOKE ALL ON public.websites FROM anon;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.websites FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.websites FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- What visitors see changes when the site is published (or unpublished / deleted), not on draft menu edits.
CREATE TRIGGER public_cache AFTER INSERT OR DELETE ON public.websites FOR EACH ROW EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
CREATE TRIGGER public_cache_update AFTER UPDATE ON public.websites
FOR EACH ROW WHEN (OLD.published_chrome IS DISTINCT FROM NEW.published_chrome OR OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint
-- A page joining or leaving a site gains or loses the site's menu.
DROP TRIGGER public_cache_update ON public.pages;
--> statement-breakpoint
CREATE TRIGGER public_cache_update AFTER UPDATE ON public.pages
FOR EACH ROW WHEN (OLD.published_content IS DISTINCT FROM NEW.published_content OR OLD.published_at IS DISTINCT FROM NEW.published_at OR OLD.slug IS DISTINCT FROM NEW.slug OR OLD.website_id IS DISTINCT FROM NEW.website_id)
EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
--> statement-breakpoint

-- Folder columns only take a folder of the right kind: funnels a 'funnel' folder, websites a 'website' folder, pages a
-- 'page' folder of their own website. A page that moves to another site (or out of one) leaves its old site's folder.
CREATE FUNCTION app.asset_folder_ref_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_kind text; v_site uuid; v_folder uuid; v_page_site uuid;
BEGIN
  IF TG_TABLE_NAME = 'pages' THEN
    IF TG_OP = 'UPDATE' AND NEW.website_id IS DISTINCT FROM OLD.website_id AND NEW.site_folder_id IS NOT DISTINCT FROM OLD.site_folder_id THEN
      NEW.site_folder_id := NULL;
    END IF;
    v_folder := NEW.site_folder_id;
    v_page_site := NEW.website_id;
  ELSE
    v_folder := NEW.folder_id;
  END IF;
  IF v_folder IS NULL THEN RETURN NEW; END IF;
  SELECT f.kind, f.website_id INTO v_kind, v_site FROM public.asset_folders f WHERE f.id = v_folder AND f.sub_account_id = NEW.sub_account_id;
  IF NOT FOUND THEN RETURN NEW; END IF; -- the foreign key reports it
  IF TG_TABLE_NAME = 'funnels' AND v_kind <> 'funnel' THEN
    RAISE EXCEPTION 'that folder is not a funnel folder' USING ERRCODE = '22023';
  ELSIF TG_TABLE_NAME = 'websites' AND v_kind <> 'website' THEN
    RAISE EXCEPTION 'that folder is not a website folder' USING ERRCODE = '22023';
  ELSIF TG_TABLE_NAME = 'pages' AND (v_kind <> 'page' OR v_site IS DISTINCT FROM v_page_site) THEN
    RAISE EXCEPTION 'that folder is not in this page''s website' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.asset_folder_ref_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER asset_folder_check BEFORE INSERT OR UPDATE OF folder_id ON public.funnels FOR EACH ROW EXECUTE FUNCTION app.asset_folder_ref_check();
--> statement-breakpoint
CREATE TRIGGER asset_folder_check BEFORE INSERT OR UPDATE OF folder_id ON public.websites FOR EACH ROW EXECUTE FUNCTION app.asset_folder_ref_check();
--> statement-breakpoint
CREATE TRIGGER asset_folder_check BEFORE INSERT OR UPDATE OF site_folder_id, website_id ON public.pages FOR EACH ROW EXECUTE FUNCTION app.asset_folder_ref_check();
--> statement-breakpoint

-- For visitors (and the editor's preview): the published menu, footer and look of the website a published page
-- belongs to, with the current address (slug) of every published page the menu or footer may link to. NULL when the
-- page is in no website, the site isn't published, or the page itself isn't published.
CREATE FUNCTION app.page_site_chrome(p_page_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'websiteId', w.id,
    'homePageId', w.home_page_id,
    'chrome', w.published_chrome,
    'slugs', coalesce((
      SELECT jsonb_object_agg(x.id, x.slug) FROM public.pages x
      WHERE x.sub_account_id = w.sub_account_id AND x.published_content IS NOT NULL
        AND (x.website_id = w.id OR x.id::text IN (SELECT jsonb_path_query(w.published_chrome, 'strict $.**.pageId') #>> '{}'))
    ), '{}'::jsonb))
  FROM public.pages p JOIN public.websites w ON w.id = p.website_id AND w.sub_account_id = p.sub_account_id
  WHERE p.id = p_page_id AND p.published_content IS NOT NULL AND w.status = 'published' AND w.published_chrome IS NOT NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.page_site_chrome(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.page_site_chrome(uuid) TO anon, authenticated;
