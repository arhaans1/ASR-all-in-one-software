-- Removes the test Super Admin account superadmin@example.com. It was added to production by hand on 2026-11-30
-- (no seed or migration creates it) and was a platform owner. Deleting the sign-in cascades to its profile and
-- platform_admins row. Nothing else in the app points at it.
DELETE FROM public.platform_admins pa
USING auth.users u
WHERE u.id = pa.user_id AND lower(u.email) = 'superadmin@example.com';
--> statement-breakpoint
DELETE FROM auth.users WHERE lower(email) = 'superadmin@example.com';
--> statement-breakpoint

-- So it can never come back: the address can't be used to sign up or be given to an existing sign-in, and it can't
-- be made a platform admin, whatever adds the row (a seed, a script or someone in the SQL editor).
CREATE FUNCTION app.block_test_superadmin() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'users' THEN
    IF lower(btrim(coalesce(NEW.email, ''))) = 'superadmin@example.com' THEN
      RAISE EXCEPTION 'superadmin@example.com is a retired test account and can''t be used' USING ERRCODE = '42501';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM auth.users u WHERE u.id = NEW.user_id AND lower(u.email) = 'superadmin@example.com') THEN
    RAISE EXCEPTION 'superadmin@example.com is a retired test account and can''t be a platform admin' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.block_test_superadmin() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER block_test_superadmin BEFORE INSERT OR UPDATE OF email ON auth.users
FOR EACH ROW EXECUTE FUNCTION app.block_test_superadmin();
--> statement-breakpoint
CREATE TRIGGER block_test_superadmin BEFORE INSERT OR UPDATE OF user_id ON public.platform_admins
FOR EACH ROW EXECUTE FUNCTION app.block_test_superadmin();
