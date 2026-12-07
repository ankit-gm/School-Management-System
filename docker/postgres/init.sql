-- Creates the non-owner runtime role `sms_app` WITHOUT BYPASSRLS.
-- Migrations run as `sms_migrator` (database owner); the API connects as `sms_app`.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'sms_app') THEN
    CREATE ROLE sms_app LOGIN PASSWORD 'dev_app_pass_change_me' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO sms_app;
ALTER DEFAULT PRIVILEGES FOR ROLE sms_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sms_app;
ALTER DEFAULT PRIVILEGES FOR ROLE sms_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO sms_app;
