-- Run once as owner with search_path set to the new private game schema.
BEGIN;
DO $$
DECLARE
  ns text := current_schema;
  api text := ns || '_api';
  tbl text;
BEGIN
  IF ns IS NULL OR ns !~ '^game_[a-z0-9_]{1,54}$' OR NOT EXISTS (
    SELECT FROM pg_roles WHERE rolname=api AND rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
  ) THEN RAISE EXCEPTION 'Invalid game schema or runtime role'; END IF;
  EXECUTE format('REVOKE ALL ON SCHEMA %I FROM PUBLIC',ns);
  EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I',ns,api);
  FOREACH tbl IN ARRAY ARRAY['players','ledger','economy_events','game_orders','reward_mail'] LOOP
    EXECUTE format('GRANT SELECT ON %I.%I TO %I',ns,tbl,api);
    EXECUTE format('CREATE POLICY game_read ON %I.%I FOR SELECT TO %I USING (true)',ns,tbl,api);
    IF tbl IN ('players','economy_events','game_orders') THEN
      EXECUTE format('GRANT INSERT ON %I.%I TO %I',ns,tbl,api);
      EXECUTE format('CREATE POLICY game_insert ON %I.%I FOR INSERT TO %I WITH CHECK (true)',ns,tbl,api);
    END IF;
    IF tbl IN ('players','game_orders') THEN
      EXECUTE format('CREATE POLICY game_update ON %I.%I FOR UPDATE TO %I USING (true) WITH CHECK (true)',ns,tbl,api);
    END IF;
  END LOOP;
  EXECUTE format('GRANT UPDATE(revision,snapshot) ON %I.players TO %I',ns,api);
  EXECUTE format('GRANT UPDATE(reversed) ON %I.game_orders TO %I',ns,api);
END $$;
COMMIT;
