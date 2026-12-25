-- Lock the per-player blacklist to the service role.
-- The bot and dashboard API routes read public.users with service_role; no
-- browser client needs it. Previously users_select/users_insert let any
-- authenticated user list the blacklist and insert arbitrary rows.
DROP POLICY IF EXISTS users_select ON public.users;
DROP POLICY IF EXISTS users_insert ON public.users;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.users FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.users TO service_role;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    INSERT INTO public.schema_migrations (version)
    VALUES ('2026-12-26T00-50-lock-users-blacklist.sql')
    ON CONFLICT (version) DO NOTHING;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
