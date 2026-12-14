-- Run once as the schema owner with search_path set to the dedicated game schema.
-- First create a separate <schema>_operator LOGIN NOINHERIT with a random password.
-- Store it in your service manager. Do not reuse the public API login.
BEGIN;
SET LOCAL lock_timeout='2s';
DO $$
DECLARE
  ns text := current_schema;
  op text := ns || '_operator';
  tbl text;
BEGIN
  IF ns IS NULL OR ns !~ '^game_[a-z0-9_]{1,49}$' OR NOT EXISTS (
    SELECT FROM pg_roles WHERE rolname=op AND rolcanlogin AND NOT rolbypassrls
    AND NOT rolsuper AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolinherit
  ) THEN RAISE EXCEPTION 'Invalid operator scope'; END IF;
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I',ns,op);
  EXECUTE format('GRANT SELECT(uid) ON %I.players TO %I',ns,op);
  EXECUTE format('GRANT SELECT(uid,id,product,diamonds,energy) ON %I.ledger TO %I',ns,op);
  EXECUTE format('GRANT SELECT,INSERT ON %I.reward_mail,%I.economy_events TO %I',ns,ns,op);
  FOREACH tbl IN ARRAY ARRAY['players','ledger','reward_mail','economy_events'] LOOP
    IF NOT EXISTS (SELECT FROM pg_class WHERE relnamespace=ns::regnamespace AND relname=tbl AND relrowsecurity)
      THEN RAISE EXCEPTION 'Missing RLS'; END IF;
    EXECUTE format('CREATE POLICY op_read ON %I.%I FOR SELECT TO %I USING(true)',ns,tbl,op);
  END LOOP;
  EXECUTE format('CREATE POLICY op_mail ON %I.reward_mail FOR INSERT TO %I WITH CHECK(expires>extract(epoch from now()))',ns,op);
  EXECUTE format($policy$CREATE POLICY op_grant ON %I.economy_events FOR INSERT TO %I
    WITH CHECK(id LIKE '["admin",%%' AND product LIKE 'admin:%%')$policy$,ns,op);
END $$;
COMMIT;
