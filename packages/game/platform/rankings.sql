-- Optional, run once as the owner in a dedicated game schema.
BEGIN;
DO $guard$
BEGIN
  IF current_schema IS NULL OR current_schema NOT LIKE 'game\_%' THEN
    RAISE EXCEPTION 'Expected private game schema';
  END IF;
END $guard$;

CREATE TABLE verified_game_actions (
  action_id uuid PRIMARY KEY,
  uid text NOT NULL REFERENCES players(uid),
  kind text NOT NULL CHECK (kind IN ('craft', 'delivery')),
  fame integer NOT NULL CHECK (fame BETWEEN 0 AND 100000000)
);
CREATE INDEX verified_game_actions_uid ON verified_game_actions(uid);
CREATE TABLE verified_game_scores (
  uid text PRIMARY KEY REFERENCES players(uid),
  crafts integer NOT NULL CHECK (crafts BETWEEN 0 AND 100000000),
  deliveries integer NOT NULL CHECK (deliveries BETWEEN 0 AND 100000000),
  fame integer NOT NULL CHECK (fame BETWEEN 0 AND 100000000)
);
CREATE INDEX verified_crafts ON verified_game_scores(crafts DESC);
CREATE INDEX verified_deliveries ON verified_game_scores(deliveries DESC);
CREATE INDEX verified_fame ON verified_game_scores(fame DESC);
REVOKE ALL ON verified_game_actions, verified_game_scores FROM PUBLIC;
ALTER TABLE verified_game_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE verified_game_scores ENABLE ROW LEVEL SECURITY;

-- Only an authoritative simulator may append completed actions, in the same
-- transaction as consuming the recipe or order. Never grant this to players.
CREATE FUNCTION apply_verified_action() RETURNS trigger LANGUAGE plpgsql
SET search_path FROM CURRENT AS $body$
BEGIN
  INSERT INTO verified_game_scores AS scores(uid, crafts, deliveries, fame)
    VALUES (NEW.uid, (NEW.kind='craft')::integer, (NEW.kind='delivery')::integer, NEW.fame)
  ON CONFLICT (uid) DO UPDATE SET
    crafts=scores.crafts+excluded.crafts,
    deliveries=scores.deliveries+excluded.deliveries,
    fame=scores.fame+excluded.fame;
  RETURN NEW;
END $body$;
REVOKE ALL ON FUNCTION apply_verified_action() FROM PUBLIC;
CREATE TRIGGER verified_action AFTER INSERT ON verified_game_actions
  FOR EACH ROW EXECUTE FUNCTION apply_verified_action();
COMMIT;
