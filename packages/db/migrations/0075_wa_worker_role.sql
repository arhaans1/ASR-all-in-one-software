-- A separate database login for the WhatsApp (QR) worker server. It can only act as app_service
-- (the server-only functions), not as signed-in users. It can't log in until an operator sets
-- its password: ALTER ROLE wa_worker WITH LOGIN PASSWORD '...' (deploy/wa-worker/setup.sh prints it).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wa_worker') THEN
    CREATE ROLE wa_worker NOLOGIN NOINHERIT;
  END IF;
  GRANT app_service TO wa_worker;
END;
$$;
