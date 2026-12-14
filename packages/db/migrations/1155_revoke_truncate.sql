-- Nobody reaches a table through the API roles' TRUNCATE (docs/ARCHITECTURE.md "API roles' table rights").
--
-- Supabase's default privileges give anon and authenticated every right on each new public table, TRUNCATE included.
-- RLS decides which rows they read and write, but TRUNCATE skips RLS. The app never truncates as these roles, and the
-- API doesn't offer it, so take it away from every public table, and from the tables later migrations make (they're
-- created by postgres, whose default privileges these are). service_role keeps its rights.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE TRUNCATE ON TABLES FROM anon, authenticated;
