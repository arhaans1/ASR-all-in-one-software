-- Docs and sheets live in Library folders (docs/SHEETS.md "In the Library").
-- 1. folder_id must be a folder of the same account; 2. docs and sheets in no folder move into one folder per account,
-- "Docs and sheets" (a doc's old library_folder key wins when that fixed folder exists); 3. a folder that still holds
-- live docs or sheets can't be deleted (binned ones fall back to no folder).

-- Moving them isn't an edit: keep updated_at as it was.
ALTER TABLE public.docs DISABLE TRIGGER set_updated_at;
--> statement-breakpoint
ALTER TABLE public.sheets DISABLE TRIGGER set_updated_at;
--> statement-breakpoint
UPDATE public.docs d SET folder_id = NULL
WHERE d.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.media_folders f WHERE f.id = d.folder_id AND f.sub_account_id = d.sub_account_id);
--> statement-breakpoint
UPDATE public.sheets s SET folder_id = NULL
WHERE s.folder_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.media_folders f WHERE f.id = s.folder_id AND f.sub_account_id = s.sub_account_id);
--> statement-breakpoint
UPDATE public.docs d SET folder_id = f.id
FROM public.media_folders f
WHERE d.folder_id IS NULL AND d.library_folder IS NOT NULL AND f.sub_account_id = d.sub_account_id AND f.system_key = d.library_folder;
--> statement-breakpoint
UPDATE public.sheets s SET folder_id = f.id
FROM public.media_folders f
WHERE s.folder_id IS NULL AND s.library_folder IS NOT NULL AND f.sub_account_id = s.sub_account_id AND f.system_key = s.library_folder;
--> statement-breakpoint
DO $$
DECLARE r record; v_id uuid;
BEGIN
  FOR r IN
    SELECT sub_account_id, agency_id FROM public.docs WHERE folder_id IS NULL
    UNION
    SELECT sub_account_id, agency_id FROM public.sheets WHERE folder_id IS NULL
  LOOP
    INSERT INTO public.media_folders (agency_id, sub_account_id, parent_id, name, position)
    VALUES (r.agency_id, r.sub_account_id, NULL, app.library_free_name(r.sub_account_id, NULL, 'Docs and sheets'), 2000)
    RETURNING id INTO v_id;
    UPDATE public.docs SET folder_id = v_id WHERE sub_account_id = r.sub_account_id AND folder_id IS NULL;
    UPDATE public.sheets SET folder_id = v_id WHERE sub_account_id = r.sub_account_id AND folder_id IS NULL;
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE public.docs ENABLE TRIGGER set_updated_at;
--> statement-breakpoint
ALTER TABLE public.sheets ENABLE TRIGGER set_updated_at;
--> statement-breakpoint
ALTER TABLE public.docs ADD CONSTRAINT docs_folder_fk FOREIGN KEY (folder_id, sub_account_id)
  REFERENCES public.media_folders (id, sub_account_id) ON DELETE SET NULL (folder_id);
--> statement-breakpoint
ALTER TABLE public.sheets ADD CONSTRAINT sheets_folder_fk FOREIGN KEY (folder_id, sub_account_id)
  REFERENCES public.media_folders (id, sub_account_id) ON DELETE SET NULL (folder_id);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.media_folder_before_delete() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = OLD.sub_account_id) THEN RETURN OLD; END IF;
  IF EXISTS (SELECT 1 FROM public.media_folders f WHERE f.parent_id = OLD.id)
    OR EXISTS (SELECT 1 FROM public.media_assets a WHERE a.folder_id = OLD.id AND a.deleted_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.docs d WHERE d.folder_id = OLD.id AND d.archived_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.sheets s WHERE s.folder_id = OLD.id AND s.archived_at IS NULL) THEN
    RAISE EXCEPTION 'empty the folder first: move or delete what''s inside it' USING ERRCODE = '23503';
  END IF;
  UPDATE public.media_assets SET folder_id = NULL WHERE folder_id = OLD.id;
  RETURN OLD;
END;
$$;
